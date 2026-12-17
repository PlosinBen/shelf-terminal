import { IDLE_TEARDOWN } from '@shared/agent-idle-teardown';
import { METRICS_EXECUTION_ABORTED, METRICS_EXECUTION_ID } from '@shared/performance-metrics';
import { CONSULTANT_ROLE, type AgentSessionRole } from '@shared/agent-consultation';
import { SKILL_RELOAD } from '@shared/skill-reload';
import { SKILL_INVOCATION as SI, validSkillInvocation, type SkillInvocation } from '@shared/skill-invocation';
import { createSkillInvocationClient } from './skill-invocation-client';
import { recoveryFromError } from '@shared/agent-init-recovery';
import { QUEUE_CANCEL as C, WORK_INTERRUPT as W } from '@shared/agent-queue-cancel';
import { CONFIG_CONTROL as CC, PRE_DISPATCH_FAILURE, validConfigControl } from '@shared/agent-config-control';
import { createSessionConfigControl } from './session-config-control';
import { validateAgentInputRequest, type AgentInputMessage } from '@shared/agent-input';
import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { randomUUID } from 'node:crypto';
import type { ConfigEditKey } from '@shared/config-ack';
import { createClaudeBackend } from './providers/claude';
import { createCodexBackend } from './providers/codex';
// `copilot` is driven by the ACP backend (the native SDK backend was deleted at
// cutover — recoverable from git history at the pre-cutover commit).
import { createCopilotBackend } from './providers/copilot';
import { createAntigravityBackend } from './providers/antigravity';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import { ANTIGRAVITY } from '@shared/antigravity';
import { validAntigravityLoginCode } from '@shared/antigravity-login-code';
import { openManualLogin } from './providers/antigravity/manual-login';
import { sanitizeEnvMap } from '@shared/project-env';
import { createCopilotUsageTestBackend } from './providers/copilot/test-agent';
import { createAntigravityTestBackend } from './providers/antigravity/test-agent';
import { FAKE_TEST_ENV } from './providers/fake/test-env';
import { createFakeBackend } from './providers/fake';
import { deleteContext, cleanupOldContexts } from './context-store';
import { runCleanupSweep } from './cleanup';
import { performShutdown } from './shutdown';
import { SESSION_ENV_KEY, writeLease, removeLease as removeSessionLease, sweepDeadSessions } from './session-sweep';
import { findPidsByEnv, readProcStartTime } from './proc-scan';
import { loadRestoreContextFor, newExecutionId, wrapSendForContext, wrapSendForExecution } from './orchestrator';
import { initAppToolClient, resolveAppToolResult } from './app-tool-client';
import { closeSharedShelfMcp, getSharedShelfMcp } from './shelf-mcp';
import { createShelfMcpLifecycle } from './shelf-mcp-lifecycle';
import { SHELF_MCP } from '@shared/shelf-mcp';
import { setLogSink, serverLog } from './server-logger';
import { AGENT_STREAM_LOG_TAG } from '@shared/agent-stream-diagnostics';
import { setWireSink } from './logger';
import { createSendQueue } from './send-queue';
import { createBackendRegistry, type BackendFactory } from './backend-registry';
import { ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE, WORKTREE_PREFS_RPC, unavailableWorktreePrefs, type WorktreePrefs, type WorktreePrefsOptions } from '@shared/worktree-agent-prefs';
import { projectAppSkills } from './providers/shared';
import type { AgentPrefs } from '@shared/types';
import type { OutgoingMessage, QueryInput, ServerBackend, PickerResolvePayload, ModelCacheClient, SendFn } from './providers/types';
import type { AgentProvider } from '@shared/types';
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  COPILOT_PROVIDER,
  FAKE_PROVIDER,
} from '@shared/agent-providers';
import { MEMORY_WIRE_TYPE } from '@shared/process-memory';
import { ACCOUNT_QUOTA_WIRE, type AccountQuotaEnvelope } from '@shared/account-quota';
import { sampleMemoryUsage, scheduleInitialMemoryReport } from './memory-report';

import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';

type Provider = AgentProvider;

interface IncomingMessage extends AccountQuotaEnvelope {
  attemptId?: string;
  inputMessage?: AgentInputMessage;
  shellResults?: import('@shared/agent-shell').AgentShellResult[];
  invocation?: SkillInvocation;
  /** Internal queue stamp; overwritten when the send arrives. */
  skillValidationEpoch?: number;
  type: typeof IDLE_TEARDOWN.CHECK | typeof SI.RESULT | 'send' | 'stop' | typeof W.REQUEST | typeof C.REQUEST | typeof CC.REQUEST | 'ping' | 'resolve_permission' | 'resolve_picker' | 'get_capabilities' | typeof ACCOUNT_QUOTA_WIRE.REFRESH | typeof WORKTREE_PREFS_RPC.QUERY | typeof WORKTREE_PREFS_RPC.ACCEPT | 'store_credential' | 'clear_credential' | 'clear_context' | 'read_task_output' | 'stop_task' | typeof SKILL_RELOAD.REQUEST | 'app_tool_result' | 'cache_reply' | 'start_login' | 'cancel_login' | 'reconnect' | typeof MEMORY_WIRE_TYPE.GET_USAGE | typeof ANTIGRAVITY.submitLoginCode;
  provider?: Provider;
  /**
   * For `type: 'send'`: executionId generated by main side so it can pre-register
   * the per-execution event dispatcher before we start emitting. Missing executionId
   * falls back to a freshly-generated one — defensive only; main always sets
   * it in the current architecture.
   */
  executionId?: string;
  cwd?: string;
  resume?: string;
  restoreConversation?: boolean;
  sessionId?: string;
  /**
   * App/tab SESSION routing key (dispatch-layering) — the demux dimension for
   * the out-of-execution messages (`resolve_permission`/`resolve_picker`/`stop_task`)
   * that today route via `activeBackend` ("whoever sent last"). DISTINCT from
   * `sessionId` (the context-store / SDK key). Populated by main now; consumed
   * once the harness routes by sid (group C). Forward-compat seam until then.
   */
  sid?: string;
  /** For `type: 'send'`: a structured config edit (picker / status-bar). When
   *  present, the provider applies it + emits a divider instead of running a
   *  query — prompt is empty for these executions. */
  configEdit?: { key: ConfigEditKey; value: string };
  value?: string;
  /** For `type: 'send'` / `type: 'cancel_queued'`: factory message ID projected as correlation
   *  key. Tracked through the send queue + echoed in the queue snapshot. */
  clientMsgId?: string;
  toolUseId?: string;
  allow?: boolean;
  /** For `type: 'ping'`: client heartbeat sequence, echoed back in pong for RTT. */
  seq?: number;
  /** For `type: 'send'` AND `type: 'get_capabilities'`: app-instance id — names
   *  this app's projected skills dir at `~/.shelf/apps/<appId>/skills` (see
   *  deployment#1). Carried on caps too so config-home providers (copilot --acp)
   *  can set COPILOT_HOME at the caps-time CLI spawn. */
  appId?: string;
  /** resolve_picker payload — picker id minted by provider, payload carries
   * index-aligned answers or { cancelled: true } (see PickerResolvePayload). */
  pickerId?: string;
  payload?: PickerResolvePayload;
  message?: string;
  requestId?: string;
  /** For `type: 'app_tool_result'`: main's reply to an app_tool request. */
  ok?: boolean;
  data?: unknown;
  error?: string;
  key?: string;
  scope?: 'once' | 'session';
  /** For `type: 'read_task_output'`: which background task's remote output_file to read. */
  taskId?: string;
  /**
   * For `type: 'get_capabilities'`: renderer's saved prefs forwarded so
   * session-stateful providers (Copilot) can seed currentModel/currentEffort/
   * currentPermissionMode closures before reporting `current*` back.
   */
  intent?: AgentPrefs;
  worktreePrefs?: WorktreePrefs;
  role?: AgentSessionRole;
}

// Session id assigned by the dispatcher at spawn (`--sid=<sid>`); undefined when
// main spawns this exec proc directly (pre-dispatcher / today's path). See send().
const EXEC_SID = process.argv.find((a) => a.startsWith('--sid='))?.split('=')[1];
const localAccountGenerations = new Map<Provider, number>();
const localAccountCache = new Map<Provider, Map<string, unknown>>();

function invalidateAccount(provider: Provider): void {
  localAccountGenerations.set(provider, localAccountGeneration(provider) + 1);
  localAccountCache.delete(provider);
  send({ type: 'status', accountChanged: true, credits: null, rateLimits: [] });
}

function localAccountGeneration(provider: Provider): number {
  return localAccountGenerations.get(provider) ?? 0;
}

function accountOutput(provider: Provider, accountGeneration: number | undefined, output: SendFn): SendFn {
  const localGeneration = localAccountGeneration(provider);
  return event => {
    if (event.type !== 'status') {
      output(event);
      return;
    }
    const { accountChanged, credits, rateLimits, ...status } = event;
    if (accountChanged) {
      invalidateAccount(provider);
      return;
    }
    if (credits === undefined && rateLimits === undefined) {
      output(event);
      return;
    }
    if (localGeneration === localAccountGeneration(provider)) {
      send({ type: 'status', credits, rateLimits, accountGeneration, accountQuotaAt: event.accountQuotaAt });
    }
    if (Object.keys(status).some(key => key !== 'type' && key !== 'accountQuotaAt')) output(status);
  };
}

function send(msg: OutgoingMessage) {
  // Under the dispatcher (dispatch-layering, option B), the exec proc stamps its
  // own `sid` on EVERY outbound message so the dispatcher can relay exec→main RAW
  // — opaque line-forwarding, never parsing the hot token stream — and main demuxes
  // by sid. Spawned directly by main (no --sid), this is a no-op → today's wire.
  const stamped = EXEC_SID ? ({ ...msg, sid: EXEC_SID } as OutgoingMessage) : msg;
  // Wire-TX diagnostic trace (debug level → off by default; flip logLevel=debug
  // to capture). Proves which events the provider actually emitted over stdout —
  // the top of the chain when tracing a sleep/network wedge where tool results
  // never reach the renderer. Skip `type:'log'` to avoid recursion (serverLog
  // routes back through this same send) and log spam. See connection-wedge trace.
  const m = stamped as unknown as Record<string, unknown>;
  if (m.type !== 'log') {
    serverLog('debug', 'wire-tx', wireSummary(m));
  }
  process.stdout.write(JSON.stringify(stamped) + '\n');
}

// ── Model-cache client (dispatch-layering group E) ───────────────────────────
// Only under a dispatcher (EXEC_SID set) is there a per-host cache servicing
// cache_get on its side-channel. Without one, get resolves a MISS → the provider
// fetches as today. `cache_reply` (dispatcher→exec) resolves the pending get.
const pendingCacheGets = new Map<string, (r: { hit: boolean; value?: unknown }) => void>();
let cacheReqSeq = 0;
function resolveCacheReply(requestId: string, hit: boolean, value: unknown): void {
  const r = pendingCacheGets.get(requestId);
  if (r) { pendingCacheGets.delete(requestId); r({ hit, value }); }
}
const dispatcherCache = (accountGeneration?: number): ModelCacheClient => ({
  get: (key, provider) => new Promise((resolve) => {
    const requestId = `cg-${cacheReqSeq++}`;
    pendingCacheGets.set(requestId, resolve);
    send({ type: 'cache_get', requestId, key, provider, accountGeneration } as unknown as OutgoingMessage);
    // Safety net: a slow/absent dispatcher must not hang init → resolve a miss.
    // A timeout is a real anomaly (the dispatcher should always reply) → fail-loud.
    setTimeout(() => {
      if (pendingCacheGets.delete(requestId)) {
        serverLog('warn', 'cache', `cache_get ${key}:${provider} timed out (no dispatcher reply in 2s) — treating as miss`);
        resolve({ hit: false });
      }
    }, 2000).unref?.();
  }),
  put: (key, provider, value) => { send({ type: 'cache_put', key, provider, value, accountGeneration } as unknown as OutgoingMessage); },
});
const modelCacheClient = EXEC_SID ? dispatcherCache() : undefined;

function accountCache(provider: Provider, generation?: number): ModelCacheClient {
  if (generation !== undefined) return dispatcherCache(generation);
  // Capture the map for this credential generation. A late put after logout
  // can only write to the detached map held by its original refresh.
  let cache = localAccountCache.get(provider);
  if (!cache) {
    cache = new Map();
    localAccountCache.set(provider, cache);
  }
  const entries = cache;
  return {
    async get(key) {
      return { hit: entries.has(key), value: entries.get(key) };
    },
    put(key, _provider, value) {
      entries.set(key, value);
    },
  };
}

/** Compact one-line summary of a wire message for the wire-tx/wire-rx traces. */
function wireSummary(m: Record<string, unknown>): string {
  const bit = (k: string, v: unknown) => (v == null ? '' : ` ${k}=${String(v).slice(0, 12)}`);
  return `type=${String(m.type)}${bit('execution', m.executionId)}${bit('msgType', m.msgType)}${bit('msgId', m.msgId)}`
    + (typeof m.content === 'string' ? ` len=${m.content.length}` : '');
}

// Route all agent-server diagnostics back to main over the wire (see
// server-logger.ts). After this, serverLog() no longer falls back to stderr.
setLogSink(send);
// New logger facade (wireLogger) shares the same wire writer. `channel` rides as
// an extra JSON field; send() forwards it verbatim. Cast bridges the decoupled
// WireLogMessage to OutgoingMessage (its {type:'log'} variant) at this one seam.
setWireSink((m) => send(m as unknown as OutgoingMessage));

// Last appId seen on a `send` — names this app's projected skills dir; used to
// keep its `.heartbeat` lease fresh + protect it from the startup sweep.
let lastAppId: string | undefined;

/**
 * Refresh the `.heartbeat` leases the cleanup sweep reads (see #70 / §5.9):
 * the version dir (when running under `~/.shelf/agent-server/<version>/`; local
 * dist runs skip it) and this app's `~/.shelf/apps/<appId>/` dir. Best-effort —
 * never break the pong reply.
 */
function touchHeartbeats(): void {
  try {
    if (/\.shelf\/agent-server\//.test(__dirname)) {
      fs.writeFileSync(path.join(__dirname, '.heartbeat'), '');
    }
  } catch { /* version lease best-effort */ }
  try {
    if (lastAppId) {
      const appDir = path.join(os.homedir(), '.shelf', 'apps', lastAppId);
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, '.heartbeat'), '');
    }
  } catch { /* app lease best-effort */ }
}

// Phase-2 crash net: tag THIS agent-server's process env so every provider CLI +
// detached task it spawns inherits SHELF_SESSION=<uuid> (set before any CLI spawns
// — spawns happen on message handling, well after boot). If we ever die abnormally
// (hard crash / force-kill, skipping the normal-closure reap), the NEXT launch's
// startup sweep finds still-alive tagged orphans and kills them. See session-sweep.ts.
const SHELF_SESSION = randomUUID();
process.env[SESSION_ENV_KEY] = SHELF_SESSION;

async function reportMemoryUsage(): Promise<void> {
  try {
    const supplementaryPids = process.platform === 'linux'
      ? findPidsByEnv(SESSION_ENV_KEY, SHELF_SESSION)
      : [];
    send(await sampleMemoryUsage({ kind: 'exec', supplementaryPids }));
  } catch (error) {
    serverLog('error', 'memory', `exec memory report failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

scheduleInitialMemoryReport(reportMemoryUsage);

let activeBackend: ServerBackend | null = null;

/**
 * Test-mode override: when SHELF_TEST_MODE=1, every provider lookup returns
 * the same fake backend regardless of requested provider name. E2E specs
 * exercise renderer + main + agent-server wire chain without spinning up
 * real Claude/Copilot SDKs. Production builds set the env to undefined so
 * this branch is dead. See agent-core#5.
 */
const TEST_MODE = process.env.SHELF_TEST_MODE === '1';

/**
 * Project the app-skill tree to a provider's declared scan path. The provider
 * declares WHERE (`skillTarget`); the agent-server does the fs (provider-boundary
 * principle — providers never touch the filesystem). No-op for providers that
 * need no projection (skillTarget → undefined). Idempotent + atomic, so calling
 * it on every caps/send/reload is safe and collapses to one real creation.
 */
function ensureSkillsProjected(backend: ServerBackend, appId: string | undefined): boolean {
  const target = backend.skillTarget?.(appId);
  if (!target) return true;
  const err = projectAppSkills(appId, target);
  if (err) serverLog('warn', 'skills', err);
  return !err;
}

/**
 * Create a provider's declared config-home BEFORE it spawns its CLI. Some CLIs
 * error if their config-home (auth / config / sessions dir) doesn't pre-exist —
 * codex is one, and a fresh appId with no app-level skills has nothing else that
 * would incidentally create it, so its caps spawn would fail (misreported as
 * "needs auth") without this. The provider only DECLARES the path (`configHome`);
 * the agent-server does the fs (provider-boundary principle). No-op for providers
 * whose CLI self-creates its home (copilot → undefined). Recursive + best-effort:
 * idempotent, so calling it on every caps/send is safe. See agent-providers#16.
 */
function ensureConfigHome(backend: ServerBackend, appId: string | undefined): void {
  const home = backend.configHome?.(appId);
  if (!home) return;
  try {
    fs.mkdirSync(home, { recursive: true });
  } catch (err: any) {
    serverLog('warn', 'config-home', `mkdir ${home} failed: ${err?.message ?? err}`);
  }
}

// Backend factory per provider. `Record<Provider, …>` makes this EXHAUSTIVE —
// adding a provider to the shared registry is a compile error until wired here.
const shelfMcpLifecycle = (role?: AgentSessionRole) => createShelfMcpLifecycle({
  start: () => getSharedShelfMcp(role),
  report: status => send({ type: SHELF_MCP.STATUS, status }),
  log: message => serverLog('error', 'shelf-mcp', message),
});

const normalShelfMcp = shelfMcpLifecycle();
const consultantShelfMcp = shelfMcpLifecycle(CONSULTANT_ROLE);
const getShelfMcp = (role?: AgentSessionRole) => (
  role === CONSULTANT_ROLE ? consultantShelfMcp : normalShelfMcp
).getEndpoint();

const antigravityProjectEnv = process.env[ANTIGRAVITY.projectEnvKey];
delete process.env[ANTIGRAVITY.projectEnvKey];

function readAntigravityProjectEnv() {
  if (!antigravityProjectEnv) return {};
  try {
    return sanitizeEnvMap(JSON.parse(antigravityProjectEnv));
  } catch {
    throw new Error('Invalid Antigravity project environment');
  }
}

const BACKEND_FACTORIES = {
  [ANTIGRAVITY_PROVIDER]: () => createAntigravityBackend({
    getShelfMcp,
    projectEnv: readAntigravityProjectEnv(),
    openManualLogin: process.env[ANTIGRAVITY.manualLoginEnvKey] === '1' ? openManualLogin : undefined,
  }),
  [CLAUDE_PROVIDER]: createClaudeBackend,
  [COPILOT_PROVIDER]: () => createCopilotBackend({ getShelfMcp }),
  [CODEX_PROVIDER]: () => createCodexBackend({ getShelfMcp }),
  [FAKE_PROVIDER]: () => createFakeBackend(FAKE_PROVIDER),
} satisfies Record<Provider, BackendFactory>;

const backendRegistry = createBackendRegistry(
  BACKEND_FACTORIES,
  TEST_MODE,
  (provider) => provider === COPILOT_PROVIDER && process.env[FAKE_TEST_ENV.COPILOT_USAGE] === '1'
    ? createCopilotUsageTestBackend()
    : provider === ANTIGRAVITY_PROVIDER ? createAntigravityTestBackend(getShelfMcp, readAntigravityProjectEnv()) : createFakeBackend(provider),
);
const worktreePreparation = new AbortController();
// One exec serves one Shelf session. Keep the consultant boundary through
// account refreshes and prohibit switching an initialized View into that role.
let consultantProvider: Provider | undefined;
let consultantSessionId: string | undefined;
let consultantContextCleared = false;
let normalSessionStarted = false;

function sessionContextSend(provider: Provider, sessionId: string | undefined, output: SendFn): SendFn {
  const persist = wrapSendForContext(provider, sessionId, output);
  return event => {
    if (!consultantContextCleared || event.type !== 'context_patch') persist(event);
  };
}

let worktreePreferenceLookup: Promise<void> | undefined;
let pendingWorktreeContext: { requestId: string; accept(): void } | undefined;

const backendAccountGenerations = new Map<Provider, { dispatcher?: number; local: number }>();
const capabilityAccounts = new Map<Provider, { dispatcher?: number; local: number; signedIn: boolean }>();

function getAccountBackend(provider: Provider, accountGeneration?: number): ServerBackend {
  const backend = backendRegistry.get(provider);
  const previous = backendAccountGenerations.get(provider);
  const local = localAccountGeneration(provider);
  if (previous && (previous.local !== local || previous.dispatcher !== accountGeneration)) backend.reconnect?.();
  backendAccountGenerations.set(provider, { dispatcher: accountGeneration, local });
  return backend;
}

const skillValidation = createSkillInvocationClient(send, message => serverLog('error', 'skill-invocation', message));

async function handleSend(msg: IncomingMessage, bindWorkInterrupt: NonNullable<QueryInput['bindWorkInterrupt']>) {
  if (msg.appId) lastAppId = msg.appId;
  const executionId = msg.executionId ?? newExecutionId();
  const loggedStreams = new Set<string>();
  const executionSend = wrapSendForExecution(executionId, output => {
    if (output.type !== 'stream' || !output.streamDiagnostic) { send(output); return; }
    const streamDiagnostic = { ...output.streamDiagnostic, executionId };
    const { msgId, streamType, content } = output;
    const key = JSON.stringify([msgId, streamType]);
    if (!loggedStreams.has(key)) {
      loggedStreams.add(key);
      serverLog('info', AGENT_STREAM_LOG_TAG, 'wire-tx', { ...streamDiagnostic, msgId, streamType, length: content.length });
    }
    send({ ...output, streamDiagnostic });
  });
  const checked = validateAgentInputRequest(msg);
  if (!checked.ok) {
    serverLog('error', 'agent-input', `Invalid input executionId=${executionId} msgId=${msg.inputMessage?.msgId}: ${checked.error}`);
    executionSend({ type: 'error', error: checked.error });
    executionSend({ type: 'status', state: 'idle' });
    return;
  }
  const message = checked.message.inputMessage;
  if (msg.invocation !== undefined) {
    if (!message || msg.configEdit || !validSkillInvocation(msg.invocation) || msg.clientMsgId !== message.msgId) throw new Error('Invalid skill invocation envelope');
    await skillValidation.validate({ executionId, msgId: message.msgId, invocation: msg.invocation }, msg.skillValidationEpoch);
    if (msg.skillValidationEpoch !== skillValidation.epoch()) throw new Error('Skill invocation was stopped before dispatch');
  }

  // A config-edit execution carries a structured edit instead of a prompt.
  const isConfigEdit = !!msg.configEdit;
  // An image-only execution has an empty prompt but DOES carry images — it's valid.
  // Every early-return below MUST emit `idle` (not just an error): the renderer
  // flipped to streaming on send, and without a terminal idle its spinner +
  // queue-flush latch wedge forever (the "whole conversation stuck" bug when an
  // image was sent with no text).
  const hasInput = !!message;
  if (!isConfigEdit && (!hasInput || !msg.cwd)) {
    executionSend({ type: 'error', error: !msg.cwd ? 'Missing cwd' : 'Missing prompt or images' });
    executionSend({ type: 'status', state: 'idle' });
    return;
  }
  if (isConfigEdit && !msg.cwd) {
    executionSend({ type: 'error', error: 'Missing cwd' });
    executionSend({ type: 'status', state: 'idle' });
    return;
  }
  const provider = msg.provider ?? CLAUDE_PROVIDER;
  let backend: ServerBackend;
  try {
    if (consultantProvider && (provider !== consultantProvider || msg.sessionId !== consultantSessionId || !activeBackend)) {
      throw new Error('Consultant session is not initialized for this provider');
    }
    backend = getAccountBackend(provider, msg.accountGeneration);
  } catch (err: any) {
    executionSend({ type: 'error', error: err.message });
    executionSend({ type: 'status', state: 'idle' });
    return;
  }
  activeBackend = backend;
  if (!consultantProvider) normalSessionStarted = true;
  // Create the config-home + project app skills to the provider's scan path BEFORE
  // the execution spawns/uses the CLI, so session/new finds them and the CLI's config-home
  // exists. Central (agent-server owns the fs).
  ensureConfigHome(backend, msg.appId);
  ensureSkillsProjected(backend, msg.appId);

  // Hydrate persisted context once per execution — providers read fields they care
  // about (e.g. `lastSdkSessionId`) without touching disk themselves.
  const restoreContext = loadRestoreContextFor(provider, msg.sessionId);
  const accountSend = accountOutput(provider, msg.accountGeneration, send);
  const cache = backend.refreshAccountStatus ? accountCache(provider, msg.accountGeneration) : undefined;
  backend.bindSessionSend?.(sessionContextSend(provider, msg.sessionId, accountSend));

  const input: QueryInput = {
    bindWorkInterrupt,
    prompt: message?.content ?? '',
    inputMessage: message,
    shellResults: msg.shellResults,
    invocation: msg.invocation,
    cwd: msg.cwd!,
    resume: consultantProvider ? undefined : msg.resume,
    attachments: message?.attachments,
    sessionId: msg.sessionId,
    configEdit: msg.configEdit,
    clientMsgId: msg.clientMsgId,
    appId: msg.appId,
    restoreContext,
  };

  const contextAware = sessionContextSend(provider, msg.sessionId, accountOutput(provider, msg.accountGeneration, executionSend));
  await backend.query(input, contextAware);

  // Post-execution: refresh account-level status (e.g. copilot credit) via the per-host
  // cache. Fire-and-forget + fail-quiet inside — must not delay readiness for the
  // next execution. Uses the base `send` (session-scoped status, executionId-less).
  void backend.refreshAccountStatus?.(cache, accountSend, input.appId);
}

async function handleStop() {
  skillValidation.close();
  const backend = activeBackend;
  if (!backend) throw new Error('stop failed: no active backend');
  await sendQueue.stop(() => backend.stop(), backend.warmConversation);
}

// ── Idle-shutdown watchdog (ssh only) ────────────────────────────────────────
// `--idle-shutdown-min=N` is passed ONLY by the ssh spawn path (remote.ts): the
// remote host is not fate-shared with the client, so it keeps running while the
// laptop sleeps / app closes. When no `ping` arrives for N minutes, self-exit to
// free remote resources; the client respawns + resumes on reconnect. Fate-shared
// transports (local/docker/wsl) suspend with the host and never pass this arg.
// N is parsed as a float so tests can use sub-minute values. See connection-health#2.
const idleArg = process.argv.find((a) => a.startsWith('--idle-shutdown-min='));
const IDLE_SHUTDOWN_MS = idleArg ? Math.max(0, Number(idleArg.split('=')[1]) || 0) * 60_000 : 0;
let watchdogTimer: NodeJS.Timeout | undefined;
function resetWatchdog() {
  if (!IDLE_SHUTDOWN_MS) return;
  if (watchdogTimer) clearTimeout(watchdogTimer);
  watchdogTimer = setTimeout(() => {
    // Death path → stderr (NOT serverLog): main stopped pinging (likely gone), so a
    // wire log wouldn't deliver/flush anyway.
    console.error(`[agent-server] idle-shutdown: no ping for ${IDLE_SHUTDOWN_MS / 60_000}min — self-exiting`);
    // This IS a normal closure (a disconnect) — agent-server is alive, so run the
    // full shutdown (reap escaped detached tasks → dispose → exit), not a bare exit.
    void shutdown();
  }, IDLE_SHUTDOWN_MS);
}
resetWatchdog(); // arm from boot — if the client never pings, it's already gone

// Wire the app-tool bridge sender so in-process bridge tools can callMain().
initAppToolClient(send);

const rl = readline.createInterface({ input: process.stdin, terminal: false });

// ── Server-owned send queue ──────────────────────────────────────────────────
// The client (renderer) eager-sends every submission; THIS side owns the timing
// (排序 + 釋放時機). The queue serializes executions one-at-a-time (concurrent execution
// handlers would race on the provider backend's module-level state — activeExecutionSend
// / abortController / activeQuery / lastSessionId) AND is introspectable so we
// emit a snapshot the renderer mirrors. Logic lives in the pure `createSendQueue`
// factory (send-queue.ts, unit-tested). See message-queue-ownership design.
const sendQueue = createSendQueue<IncomingMessage>({
  prepare: msg => getAccountBackend(msg.provider ?? CLAUDE_PROVIDER, msg.accountGeneration).ensureConversation?.(),
  handle: handleSend,
  // Session-level (no executionId) so main routes it to the `onQueue` sink.
  emitSnapshot: (items) => send({ type: 'queue', items }),
  // Dropped queued send → terminal idle on its executionId, or main's per-execution
  // generator (registered before the send was sent) hangs forever.
  terminateExecution: (executionId, reason) => send({ type: 'status', state: 'idle', executionId, [METRICS_EXECUTION_ABORTED]: true, [PRE_DISPATCH_FAILURE]: reason }),
  onHandleError: (msg, err, preDispatch) => {
    serverLog('error', 'agent-execution', `executionId=${msg.executionId} msgId=${msg.inputMessage?.msgId} bindingId=${msg.invocation?.bindingId}: ${String(err)}`);
    const tid = msg.executionId ?? '';
    const reason = err instanceof Error ? err.message : String(err);
    if (!preDispatch) send({ type: 'error', error: reason, [METRICS_EXECUTION_ID]: tid });
    send({ type: 'status', state: 'idle', executionId: tid, [PRE_DISPATCH_FAILURE]: preDispatch ? reason : undefined });
  },
  // Never silent: a cancel that didn't cleanly remove a queued item. 'cancel-
  // running' is a benign race (snapshot re-promotes); 'cancel-unknown' is a real
  // desync worth investigating → warn, routed to main's logger over the wire.
  onAnomaly: (reason, clientMsgId) => {
    serverLog('warn', 'send-queue', `${reason} clientMsgId=${clientMsgId}`);
  },
});

const configureSession = createSessionConfigControl(sendQueue, update => {
  if (update.error) serverLog('warn', 'config-control', `${update.error} requestId=${update.requestId}`);
  send({ type: CC.RESPONSE, ...update });
}, send);

rl.on('line', (line) => {
  let msg: IncomingMessage;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ type: 'error', error: 'Invalid JSON' });
    return;
  }

  switch (msg.type) {
    case CC.REQUEST: {
      if (!validConfigControl(msg)) { serverLog('error', 'config-control', 'Invalid session configuration request'); break; }
      void configureSession(msg, activeBackend ?? undefined).catch(error => serverLog('error', 'config-control', String(error)));
      break;
    }
    case SI.RESULT:
      skillValidation.receive(msg);
      break;
    case 'send':
      sendQueue.enqueue({ ...msg, skillValidationEpoch: skillValidation.epoch() });
      break;
    case C.REQUEST:
      if (typeof msg.clientMsgId !== 'string') {
        serverLog('error', 'send-queue', `Invalid cancel request reqId=${msg.requestId}`);
        break;
      }
      {
        const result = sendQueue.cancel(msg.clientMsgId);
        if (typeof msg.requestId === 'string') send({ type: C.RESPONSE, requestId: msg.requestId, clientMsgId: msg.clientMsgId, ...result });
      }
      break;
    case W.REQUEST: {
      const { clientMsgId, requestId } = msg;
      if (typeof clientMsgId !== 'string' || !clientMsgId || typeof requestId !== 'string') {
        serverLog('error', 'send-queue', 'Invalid targeted interrupt request');
        break;
      }
      const frame = { type: W.RESPONSE, requestId, clientMsgId };
      void sendQueue.interruptRunning(clientMsgId).then(
        result => send({ ...frame, ...result }),
        error => send({ ...frame, error: String(error) }),
      );
      break;
    }
    case 'stop':
      // Stop cancels waiting messages and unstarted controls, then holds
      // dispatch until provider interruption/teardown completes.
      if (typeof msg.requestId === 'string') {
        void handleStop().then(
          () => send({ type: 'stop_result', requestId: msg.requestId!, ok: true }),
          (err) => {
            const error = (err as Error)?.message ?? String(err);
            serverLog('error', 'stop', `${error} reqId=${msg.requestId}`);
            send({ type: 'stop_result', requestId: msg.requestId!, ok: false, error });
          },
        );
      } else {
        // Legacy/non-RPC caller: still fail loud if provider cancellation fails.
        void handleStop().catch((err) => serverLog('error', 'stop', (err as Error)?.message ?? String(err)));
      }
      break;
    case IDLE_TEARDOWN.CHECK:
      if (typeof msg.requestId === 'string') {
        const safe = sendQueue.canHibernate() && activeBackend?.canHibernate?.() !== false;
        send({ type: IDLE_TEARDOWN.RESULT, requestId: msg.requestId, safe });
      }
      break;
    case 'ping':
      // Heartbeat: echo `seq` (client measures RTT on its own clock), refresh the
      // version-dir liveness lease the cleanup sweep reads (§5.9), and reset the
      // ssh idle-shutdown watchdog (the client is alive).
      send({ type: 'pong', seq: msg.seq });
      touchHeartbeats();
      resetWatchdog();
      break;
    case MEMORY_WIRE_TYPE.GET_USAGE:
      void reportMemoryUsage();
      break;
    case 'resolve_permission':
      if (activeBackend && msg.toolUseId !== undefined) {
        activeBackend.resolvePermission?.(msg.toolUseId, msg.allow ?? false, msg.message, msg.scope);
      }
      break;
    case 'resolve_picker':
      if (activeBackend && msg.pickerId !== undefined && msg.payload !== undefined) {
        activeBackend.resolvePicker?.(msg.pickerId, msg.payload);
      }
      break;
    case 'app_tool_result':
      // main's reply to an app_tool request — resolve the awaiting bridge tool.
      if (typeof msg.requestId === 'string') {
        resolveAppToolResult(msg.requestId, { ok: msg.ok ?? false, data: msg.data, error: msg.error });
      }
      break;
    case 'cache_reply':
      // dispatcher's answer to a cache_get (group E) — resolve the pending get.
      if (typeof msg.requestId === 'string') {
        resolveCacheReply(msg.requestId, (msg as any).hit ?? false, (msg as any).value);
      }
      break;
    case 'stop_task':
      // Fire-and-forget: the provider stops the task; the resulting
      // task_notification('stopped') flows back via the task_event lane.
      if (activeBackend && msg.taskId !== undefined) {
        void activeBackend.stopTask?.(msg.taskId);
      }
      break;
    case WORKTREE_PREFS_RPC.QUERY: {
      const provider = msg.provider ?? CLAUDE_PROVIDER;
      if (provider === ANTIGRAVITY_PROVIDER) {
        const reply = (options: WorktreePrefsOptions) =>
          send({ type: WORKTREE_PREFS_RPC.RESULT, requestId: msg.requestId ?? '', options });
        const unavailable = unavailableWorktreePrefs(ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE);
        const lookup = activeBackend?.readCachedWorktreePrefs?.(msg.worktreePrefs?.model, worktreePreparation.signal);
        if (lookup) void lookup.then(reply, () => reply(unavailable));
        else reply(unavailable);
        break;
      }
      worktreePreferenceLookup = (async () => {
        let options;
        try {
          const backend = backendRegistry.get(provider);
          ensureConfigHome(backend, msg.appId);
          options = await backend.queryPreferenceOptions?.(
            { cwd: msg.cwd ?? process.cwd(), appId: msg.appId, signal: worktreePreparation.signal },
            msg.worktreePrefs ?? {},
            modelCacheClient,
          ) ?? unavailableWorktreePrefs('This provider does not offer preference discovery.');
        } catch (error) {
          serverLog('warn', 'worktree-prefs', `${provider} preference query failed: ${String(error)}`);
          options = unavailableWorktreePrefs('The provider did not return preference options.');
        }
        send({ type: WORKTREE_PREFS_RPC.RESULT, requestId: msg.requestId ?? '', options });
      })();
      break;
    }
    case WORKTREE_PREFS_RPC.ACCEPT:
      if (pendingWorktreeContext && pendingWorktreeContext.requestId === msg.requestId) {
        pendingWorktreeContext.accept();
        pendingWorktreeContext = undefined;
      }
      break;
    case 'get_capabilities': {
      const provider = msg.provider ?? CLAUDE_PROVIDER;
      pendingWorktreeContext = undefined;
      const account = { dispatcher: msg.accountGeneration, local: localAccountGeneration(provider), signedIn: false };
      capabilityAccounts.set(provider, account);
      (async () => {
        try {
          if (msg.role === CONSULTANT_ROLE) {
            if (normalSessionStarted) throw new Error('Cannot switch an Agent View to consultant mode');
            if (!msg.sessionId) throw new Error('Missing consultant session identity');
            consultantProvider ??= provider;
            consultantSessionId ??= msg.sessionId;
          } else if (!consultantProvider) {
            normalSessionStarted = true;
          }
          if (consultantProvider && consultantProvider !== provider) throw new Error('Cannot switch consultant provider');
          if (consultantProvider && consultantSessionId !== msg.sessionId) throw new Error('Cannot switch consultant session');
          const backend = getAccountBackend(provider, msg.accountGeneration);
          if (msg.appId) lastAppId = msg.appId;
          // Create the config-home + project skills before caps — the CLI spawns
          // during gatherCapabilities (config-home providers), so both must exist
          // by then (codex errors if CODEX_HOME is absent → misreported as auth).
          ensureConfigHome(backend, msg.appId);
          ensureSkillsProjected(backend, msg.appId);
          const restoreContext = loadRestoreContextFor(provider, msg.sessionId);
          if (consultantProvider && msg.restoreConversation === true && !restoreContext?.lastSdkSessionId) {
            throw new Error('The original consultation conversation is unavailable');
          }
          const contextSend = sessionContextSend(provider, msg.sessionId, accountOutput(provider, msg.accountGeneration, send));
          if ((msg.worktreePrefs || msg.role === AUTOPILOT_WORKER_ROLE) && msg.requestId) {
            const deferred: OutgoingMessage[] = [];
            let accepted = false;
            backend.bindSessionSend?.(event => {
              if (accepted) contextSend(event);
              else if (event.type === 'context_patch') deferred.push(event);
            });
            pendingWorktreeContext = { requestId: msg.requestId, accept() {
              accepted = true;
              for (const event of deferred.splice(0)) contextSend(event);
            } };
          } else {
            backend.bindSessionSend?.(contextSend);
          }
          const restoring = backend.ensureConversation?.();
          await restoring;
          const caps = await backend.gatherCapabilities?.(
            msg.cwd ?? process.cwd(),
            msg.sessionId,
            restoring ? undefined : msg.intent,
            modelCacheClient,
            msg.appId,
            restoreContext,
            msg.worktreePrefs,
            consultantProvider ? CONSULTANT_ROLE : msg.role,
            msg.restoreConversation === true,
          );
          activeBackend = backend;
          account.signedIn = !!caps && !caps.authRequired;
          send({ type: 'capabilities', requestId: msg.requestId ?? '', ...(caps ?? {}) });
        } catch (err: any) {
          // Real data loss: gatherCapabilities threw → response carries only
          // `error`, and remote.ts resolves an all-empty caps (perm modes vanish).
          // Loud so the true cause (e.g. Copilot listModels network throw) is visible.
          serverLog('error', 'caps', `${provider} gatherCapabilities threw: ${err?.message ?? err} reqId=${msg.requestId ?? ''}`);
          send({ type: 'capabilities', requestId: msg.requestId ?? '', error: err?.message ?? String(err), recovery: recoveryFromError(err) });
        }
      })();
      break;
    }
    case ACCOUNT_QUOTA_WIRE.REFRESH: {
      const { provider, accountGeneration, requestId, appId } = msg;
      void (async () => {
        try {
          if (!provider) return;
          const confirmed = capabilityAccounts.get(provider);
          if (!confirmed?.signedIn || confirmed.dispatcher !== accountGeneration || confirmed.local !== localAccountGeneration(provider)) return;
          const backend = backendRegistry.get(provider);
          await backend.refreshAccountStatus?.(accountCache(provider, accountGeneration), accountOutput(provider, accountGeneration, send), appId);
        } catch {
          serverLog('warn', 'account-quota', 'Initial account quota refresh failed', { provider });
        } finally {
          if (requestId) send({ type: ACCOUNT_QUOTA_WIRE.COMPLETE, requestId });
        }
      })();
      break;
    }
    case 'store_credential': {
      const provider = msg.provider ?? CLAUDE_PROVIDER;
      (async () => {
        try {
          const backend = backendRegistry.get(provider);
          if (!backend.storeCredential) throw new Error(`Provider ${provider} does not accept API keys`);
          await backend.storeCredential(msg.key ?? '');
          invalidateAccount(provider);
          send({ type: 'credential_stored', requestId: msg.requestId ?? '', ok: true });
        } catch (err: any) {
          send({ type: 'credential_stored', requestId: msg.requestId ?? '', ok: false, error: err?.message ?? String(err) });
        }
      })();
      break;
    }
    case 'clear_credential': {
      const provider = msg.provider ?? CLAUDE_PROVIDER;
      (async () => {
        try {
          const backend = backendRegistry.get(provider);
          if (!backend.clearCredential) throw new Error(`Provider ${provider} has no credential to clear`);
          await backend.clearCredential();
          invalidateAccount(provider);
          send({ type: 'credential_cleared', requestId: msg.requestId ?? '', ok: true });
        } catch (err: any) {
          send({ type: 'credential_cleared', requestId: msg.requestId ?? '', ok: false, error: err?.message ?? String(err) });
        }
      })();
      break;
    }
    case 'read_task_output': {
      const provider = msg.provider ?? CLAUDE_PROVIDER;
      (async () => {
        try {
          const backend = backendRegistry.get(provider);
          if (!backend.readTaskOutput) throw new Error(`Provider ${provider} does not support reading task output`);
          const content = await backend.readTaskOutput(msg.taskId ?? '');
          send({ type: 'task_output', requestId: msg.requestId ?? '', content });
        } catch (err: any) {
          send({ type: 'task_output', requestId: msg.requestId ?? '', error: err?.message ?? String(err) });
        }
      })();
      break;
    }
    case SKILL_RELOAD.REQUEST: {
      // App-level skills changed: main refreshed the L1 canonical tree. Re-project
      // each provider's L2 target (central — agent-server owns the fs; a no-op for
      // symlink providers since the live source is already followed, real work for
      // copy-mode), THEN tell EVERY provider to re-scan on its live session. App
      // skills are app-global, not per-session; each reload is best-effort + no-op
      // without a live session. Emit a `skills_reloaded` result via the BASE send.
      const deferred: ServerBackend[] = [];
      const reload = async (backend: ServerBackend) => {
        try {
          await backend.waitForConversation?.();
          const result = await backend.reloadSkills?.();
          if (result?.reloaded) send({ type: SKILL_RELOAD.RESULT, ok: result.ok, ...(result.error ? { error: result.error } : {}) });
        } catch (error) {
          send({ type: SKILL_RELOAD.RESULT, ok: false, error: String(error) });
        }
      };
      for (const b of backendRegistry.values()) {
        if (!ensureSkillsProjected(b, lastAppId)) continue;
        if (b.reloadSkillsRequiresIdle) deferred.push(b);
        else if (b.reloadSkills) void reload(b);
      }
      if (deferred.length) sendQueue.scheduleMaintenance(async () => {
        for (const backend of deferred) await reload(backend);
      });
      break;
    }
    case 'start_login': {
      // Interactive device-flow login (fire-and-forget). The provider spawns its
      // CLI login, forwards the parsed prompt via the BASE `send` (executionId-less,
      // like auth_required), and emits auth_login_done on exit. See
      // features copilot-device-login.
      const provider = msg.provider ?? COPILOT_PROVIDER;
      try {
        const backend = backendRegistry.get(provider);
        if (!backend.startLogin) {
          send({ type: 'auth_login_done', provider, ok: false, error: `Provider ${provider} has no interactive login` });
          break;
        }
        backend.startLogin(msg.cwd ?? process.cwd(), event => {
          if (event.type === 'auth_login_done' && event.ok) invalidateAccount(provider);
          send(event);
        });
      } catch (err: any) {
        send({ type: 'auth_login_done', provider, ok: false, error: err?.message ?? String(err) });
      }
      break;
    }
    case 'cancel_login':
      // Best-effort: cancel a running login on whichever backend is active.
      activeBackend?.cancelLogin?.();
      break;
    case ANTIGRAVITY.submitLoginCode:
      if (typeof msg.attemptId === 'string' && validAntigravityLoginCode(msg.value)) {
        backendRegistry.get(ANTIGRAVITY_PROVIDER).submitLoginCode?.(msg.attemptId, msg.value);
      }
      break;
    case 'reconnect': {
      // Post-login re-init (Gap C): drop the provider's live ACP connection so the
      // next caps/execution respawns and re-reads the config-home credentials the device-
      // login just wrote. No-op for providers without a long-lived process. main
      // sends this right before re-fetching capabilities (order preserved by the
      // FIFO stdin stream — reconnect runs synchronously before get_capabilities).
      const provider = msg.provider ?? COPILOT_PROVIDER;
      try {
        backendRegistry.get(provider).reconnect?.();
        backendAccountGenerations.delete(provider);
        capabilityAccounts.delete(provider);
      } catch (err: any) {
        serverLog('warn', 'exec', `reconnect failed: ${err?.message ?? err}`, { provider });
      }
      break;
    }
    case 'clear_context': {
      if (msg.sessionId && (!consultantProvider || msg.sessionId === consultantSessionId)) {
        if (consultantProvider) consultantContextCleared = true;
        deleteContext(msg.sessionId);
        // Tell every provider that has cached state for this session to drop it,
        // so they don't try to resume from a now-deleted lastSdkSessionId on
        // the next execution. Sync per-backend call — they just clear in-memory refs.
        for (const b of backendRegistry.values()) b.resetSession?.(msg.sessionId);
      }
      break;
    }
    default: {
      // Fail-loud on an unknown wire command instead of silently dropping it —
      // a main↔agent-server protocol drift must leave a trace, not vanish.
      serverLog('warn', 'exec', 'unknown incoming message type — ignored', { type: (msg as any)?.type });
      break;
    }
  }
});

// Every NORMAL agent-server closure funnels through shutdown(): reap escaped
// detached tasks, dispose backends, exit. Called from BOTH the stdin-close handler
// and the idle watchdog; `shuttingDown` makes it idempotent (both can fire). It
// ALWAYS reaps — a closure while we're alive is a real end of session (no
// reconnect). Only an ABNORMAL closure (agent-server itself died) skips this →
// crash net (Phase 2). Reap timeout is bounded so a hung provider RPC can't stall.
let shuttingDown = false;
const REAP_TIMEOUT_MS = 2000;

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  worktreePreparation.abort();
  if (worktreePreferenceLookup) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([worktreePreferenceLookup, new Promise<void>(resolve => { timer = setTimeout(resolve, 1200); })])
      .finally(() => clearTimeout(timer));
  }
  closeSharedShelfMcp();
  await performShutdown({
    backends: backendRegistry.values(),
    reapTimeoutMs: REAP_TIMEOUT_MS,
    log: (level, msg) => serverLog(level, 'reaper', msg),
    // Normal closure: we just reaped our own detached tasks, so drop our crash-net
    // lease — next launch must NOT sweep a session that shut down cleanly.
    exit: () => {
      removeSessionLease(SHELF_SESSION);
      process.exit(0);
    },
  });
}

rl.on('close', () => {
  void shutdown();
});

cleanupOldContexts();
// Reclaim stale ~/.shelf dirs via heartbeat-lease (replaces the old eager
// "delete every other version" cleanup that thrashed on shared remotes — see
// #70 / §5.9). currentVersion = our own deploy dir name. lastAppId is unknown
// until the first capability request or send, so keep fresh-lease dirs here.
runCleanupSweep(path.basename(__dirname), lastAppId);
// Phase-2 crash net: reap detached tasks left by a PRIOR agent-server that died
// abnormally (Linux only — no-op where /proc is absent). Best-effort + BEFORE
// registering our own lease, so we never sweep ourselves. A normal shutdown
// removes its own lease (it already reaped), so a lingering lease ⇒ a crash.
try {
  sweepDeadSessions((level, msg) => serverLog(level, 'session-sweep', msg));
} catch (err: any) {
  serverLog('warn', 'session-sweep', `startup sweep failed: ${err?.message ?? err}`);
}
writeLease({ session: SHELF_SESSION, ownerPid: process.pid, ownerStartTime: readProcStartTime(process.pid), createdAt: Date.now() });
send({ type: 'ready' });
