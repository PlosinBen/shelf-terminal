import { isNotesTrashOperation } from '@shared/notes-trash';
import { isNotesOperation } from '@shared/markdown-note';
import { METRICS_EXECUTION_ABORTED } from '@shared/performance-metrics';
import { IDLE_TEARDOWN } from '@shared/agent-idle-teardown';
import { SKILL_RELOAD } from '@shared/skill-reload';
import { parseAgentStreamDiagnostic } from '@shared/agent-stream-diagnostics';
import { BOARD_OP } from '@shared/agent-message-board';
import { isConsultationOperation, type AgentSessionRole } from '@shared/agent-consultation';
import { ANTIGRAVITY, assertAntigravityPlatformSupport } from '@shared/antigravity';
import { antigravityRoot } from '../../agent-server/providers/antigravity/runtime';
import { WORKTREE_MERGE as M } from '@shared/worktree-merge';
import { readAgentExecution } from '@shared/agent-execution';
import { SKILL_INVOCATION as SI, SKILL_COMMAND_ERROR as SCE, validSkillValidationRequest } from '@shared/skill-invocation';
import { AGENT_DIFF_ERROR, readAgentDiff } from '@shared/agent-diff';
import { AgentInitializationError, readInitRecovery, savedPrefRecovery } from '@shared/agent-init-recovery';
import { ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE, WORKTREE_PREFS_RPC, WORKTREE_PREF_KEYS, type WorktreePrefs, type WorktreePrefsOptions, type WorktreePrefKey, resolveChildPreferences, unavailableWorktreePrefs } from '@shared/worktree-agent-prefs';
import { CONFIG_CONTROL as CC, PRE_DISPATCH_FAILURE, validConfigControl, isConfigControlPending, type ConfigControlUpdate } from '@shared/agent-config-control';
import { QUEUE_CANCEL as C, WORK_INTERRUPT as W } from '@shared/agent-queue-cancel';
import { log } from '@shared/logger';
import { SHELF_PERMISSION_CONTROL } from '@shared/permission-controls';
import type { AgentPrefs, Connection, AgentProvider, AgentInitPhase, AgentQueueItem, TaskEvent, ConnectionHealth, ConnectionHealthState } from '@shared/types';
import type { AgentBackend, AgentEvent, AgentQueryOptions, PickerResolvePayload, ProviderCapabilities, StatusSegment } from './types';
import { ConnectionHealthTracker, DEFAULT_HEALTH_THRESHOLDS } from './connection-health';
import type { ChildProcess } from 'child_process';
import { createConnector, type ProcessRequest } from '../connector';
import { randomUUID } from 'crypto';
import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { shellSingleQuote } from '../connector/file-utils';
import { resolveProjectEnv } from '../project-env';
import type { EnvMap } from '@shared/project-env';
import { createExecutionDispatcher, type PermissionHandler } from './execution-dispatcher';
import { createDispatcherConnection, type DispatcherConnection, type DispatcherProc } from './dispatcher-connection';
import { getAppInstanceId } from '../app-instance-id';
import {
  AGENT_PROVIDERS,
  ANTIGRAVITY_PROVIDER,
  AGENT_RUNTIME_KIND,
  type AgentRuntimeKind,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  COPILOT_PROVIDER,
  providerLabel,
} from '@shared/agent-providers';
import { ACCOUNT_QUOTA_WIRE, isQuotaResetAt } from '@shared/account-quota';
import { skillsSourceRoot, listSkillFilesRel, hashSkillsTree, isExecutableSkillFile } from '../skills-projection';
import { SKILL_PROJECTION_BACKUP_SUFFIX, SKILL_PROJECTION_STAGING_SUFFIX } from '@shared/skill-projection-fs';
import { syncMcpForConnection } from '../mcp-remote';
import { transportPutDir, composeRemotePath } from '../connector/transport';
import { shelfPlacement, ShelfFileTypeSkill } from '@shared/shelf-paths';
import { bindDownloadTarget } from '../browser-download';
import { WEB_DOWNLOAD } from '@shared/web-session';
import { handleAppTool, type AppToolContext } from './app-tool';
import { isDelegationOperation, isTaskOperation } from './delegation-runtime';
import { DELEGATION as D } from '@shared/agent-delegation';
import { SHELF_MCP, parseShelfMcpStatus } from '@shared/shelf-mcp';
import { buildWorktreeAppToolAuditEvent } from './app-tool-audit';
import { connectionScopeKey } from '@shared/process-memory';
import {
  MEMORY_WIRE_TYPE,
  parseMemoryUsageReport,
  type MemoryUsageReport,
} from '@shared/process-memory';
import {
  detectTargetFromProbe,
  targetId,
  isRemoteNodeSupported,
  REMOTE_NODE_RANGE,
  TARGET_PROBE_CMD,
  type RuntimeTarget,
} from './runtime-target';
import { CLAUDE_SDK_VERSION, COPILOT_CLI_VERSION, CODEX_CLI_VERSION } from './agent-runtime-versions';
import { ensureNodeCached, ensureClaudeCached, ensureCopilotCached, ensureCodexNativeCached, ensureAntigravityCached } from './runtime-cache';
import {
  deployRoot,
  agentServerDir,
  deployFilesForTarget,
  executableDeployFiles,
  needsDeploy,
  missingFiles,
  DEPLOYED_SENTINEL,
  type DeployFile,
  type ProviderRuntimeBinding,
  type RemoteInventory,
} from './deploy-layout';

const CAPABILITIES_TIMEOUT_MS = 30_000;

export class CapabilitiesTimeoutError extends Error {
  constructor() {
    super(`getCapabilities timed out after ${CAPABILITIES_TIMEOUT_MS / 1000}s — agent-server did not respond`);
    this.name = 'CapabilitiesTimeoutError';
  }
}

/**
 * How to launch agent-server on a target. `nodeBin` is `'node'` (local/wsl —
 * use the target's own node) or an absolute `<root>/node` (ssh/docker — the
 * Node runtime we shipped). `indexPath` is the agent-server bundle on the target.
 */
interface DeployResult {
  nodeBin: string;
  indexPath: string;
}

interface RemoteProcess {
  sendLine: (msg: object) => void;
  /**
   * Register a execution so agent-server events tagged with `executionId` get routed to
   * the returned AsyncGenerator. MUST be called before `sendLine({type:'send',executionId,...})`
   * so the dispatcher knows where to deliver events that may arrive before
   * the registration completes. Generator ends on first `state:'idle'` event.
   */
  registerSkillValidation?: (executionId: string, handler: (request: unknown) => void) => () => void;
  registerExecution: (executionId: string, permissionHandler: PermissionHandler, observeContent?: (event: AgentEvent) => void) => AsyncGenerator<AgentEvent>;
  /** Wait for agent-server's `{type:'ready'}` signal. Resolves false on timeout. */
  awaitReady: (timeoutMs?: number) => Promise<boolean>;
  onResponse: (requestId: string, expectedType: string, handler: (payload: any) => void) => () => void;
  kill: () => void;
}

const directProcesses = new Set<RemoteProcess>();
// Leave time for both the provider's native cancel and its subsequent CLI exit.
const STOP_CONFIRM_TIMEOUT_MS = 20_000;

/** Main-owned round trigger: one command per live dispatcher/direct exec route. */
export function requestAllAgentMemoryUsage(): void {
  for (const [scopeKey, entry] of dispatchers) {
    try {
      entry.conn.requestMemoryUsage();
    } catch (error) {
      log.error('agent-remote', `memory request failed for dispatcher ${scopeKey}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const proc of directProcesses) {
    try {
      proc.sendLine({ type: MEMORY_WIRE_TYPE.GET_USAGE });
    } catch (error) {
      log.error('agent-remote', `memory request failed for direct exec: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export function createRemoteBackend(
  connection: Connection,
  initScript?: string,
  provider: AgentProvider = CLAUDE_PROVIDER,
  sessionId?: string,
  // Optional per-tab init-phase reporter — main wires it to AGENT_INIT_STATUS
  // so the renderer's spinner text refines as deploy/spawn/probe progress.
  // Defaults to no-op, keeping the backend connection-agnostic.
  onPhase?: (phase: AgentInitPhase) => void,
  // Optional per-tab background-task sink — main wires it to
  // AGENT_BACKGROUND_TASKS. Session-level (NOT per-execution): a backgrounded task
  // outlives the execution that spawned it. See background-tasks#2.
  onTaskEvent?: (ev: TaskEvent) => void,
  // Optional sink for a server-initiated execution (auto-resume prose after a
  // background task finishes). Receives the executionId + the execution's event
  // generator to drain into the renderer. See background-tasks#2.
  onServerExecution?: (executionId: string, events: AsyncGenerator<AgentEvent>) => void,
  // Optional per-connection health sink — main wires it to
  // AGENT_CONNECTION_HEALTH. Driven by the heartbeat round-trip (see §5.9 /
  // connection-health.ts). Fires only on health-state change.
  onHealth?: (health: ConnectionHealth) => void,
  // Optional session-level sink for the server-owned send-queue snapshot. Main
  // wires it to IPC.AGENT_QUEUE. Session-scoped (executionId-less), like onTaskEvent.
  // See message-queue-ownership.
  onQueue?: (items: AgentQueueItem[], execDown?: boolean) => void,
  // Optional session-level sink for an app-skill reload result. Main wires it to
  // a system/error AGENT_MESSAGE in this tab's view. executionId-less, like onQueue.
  // See skill-reload feedback.
  onSkillsReloaded?: (ok: boolean, error?: string) => void,
  // Optional session-level sink for DISPLAY events delivered by tabId instead of
  // the per-execution generator (Phase 2 executionId-scoping). Main wires it to
  // dispatchEvent. See executionId-scoping.
  onSessionEvent?: (event: AgentEvent) => void,
  // Owning project id — threaded into the app_tool bridge so the web.fetch gate
  // can key its grant on (projectId, origin). Connection-agnostic; defaults empty.
  projectId?: string,
  memorySinks?: {
    session?: (report: MemoryUsageReport) => void;
    host?: (report: MemoryUsageReport) => void;
    hostStarted?: () => void;
    hostStopped?: () => void;
  },
  initializationSource?: {
    read(): { role?: AgentSessionRole; intent?: AgentPrefs; worktreePrefs?: WorktreePrefs; appPreferenceKeys?: readonly WorktreePrefKey[] };
    confirmWorktreePrefs?(prefs: WorktreePrefs, applied?: WorktreePrefs, fallback?: string): Promise<void>;
    onFailure(error: unknown): void;
    onReady?(): void;
  },
  viewContext?: Pick<AppToolContext, 'agentViewId' | 'agentTabId' | 'consultationId' | 'provider'>,
  resumeConversation = false,
): AgentBackend & {
  wake(cwd: string): Promise<void>;
  canHibernate(): Promise<boolean>;
  clearStoredContext(cwd: string): Promise<void>;
  queryPreferenceOptions(cwd: string, draft: WorktreePrefs, signal: AbortSignal): Promise<WorktreePrefsOptions>;
} {
  let remoteProc: RemoteProcess | null = null;
  let startingProc: RemoteProcess | null = null;
  let initializedProc: RemoteProcess | null = null;
  let initializationEpoch = 0;
  let processGeneration = 0;
  let channelGeneration = 0;
  let cancelControl: (() => void) | undefined;
  let controlUncertain: { epoch: number; update: ConfigControlUpdate } | undefined;
  const sessionEvent = (channel: number) => (event: AgentEvent) => {
    if (channelGeneration !== channel) return;
    if (event.type === CC.RECONCILED) {
      const write = controlUncertain;
      if (write?.epoch !== processGeneration || write.update.requestId !== event.update.requestId
        || write.update.key !== event.update.key || write.update.value !== event.update.value) return;
      controlUncertain = undefined;
    }
    onSessionEvent?.(event);
  };
  let cancelCapabilities: (() => void) | undefined;
  let initializing: { proc: RemoteProcess; epoch: number; promise: Promise<ProviderCapabilities> } | null = null;
  let waking: Promise<RemoteProcess> | undefined;
  let restoreConversation = resumeConversation;
  function invalidateInitialization(): void {
    cancelControl?.();
    cancelCapabilities?.();
    initializationEpoch++;
    initializedProc = null;
    initializing = null;
  }
  function onExecDown(): void {
    restoreConversation ||= initializedProc !== null;
    processGeneration++;
    invalidateInitialization();
    onQueue?.([], true);
  }
  let deployed = false;
  let deployResult: DeployResult | null = null;
  // Single in-flight init shared by concurrent callers. getCapabilities (on tab
  // open) and query (on first send) fire almost together, so without this BOTH
  // would pass the `!deployed` check and run deploySelfContained concurrently —
  // the two deploys then collide copying the same files (one deploy's spawned
  // `<root>/node` is already executing while the other `cp`s over it → ETXTBSY
  // "Text file busy", failing one execution nondeterministically). Reset on failure
  // so a later call can retry (e.g. after the user authenticates on the remote).
  let initInFlight: Promise<RemoteProcess | null> | null = null;
  // Last init failure message, so the UI shows the real cause (e.g. a stale-package
  // bundle-missing error) instead of the generic "Failed to start agent-server".
  let lastInitError: string | null = null;

  function ensureProcReady(cwd: string, reportPhase = true, signal?: AbortSignal): Promise<RemoteProcess | null> {
    if (remoteProc) return Promise.resolve(remoteProc);
    if (!initInFlight) {
      const epoch = initializationEpoch;
      initInFlight = (async () => {
        if (!deployed) {
          if (reportPhase) onPhase?.('deploying');
          deployResult = await deployAgentServer(connection, provider);
          deployed = true;
        }
        const downloadTarget = await bindDownloadTarget(connection, cwd);
        signal?.throwIfAborted();
        if (initializationEpoch !== epoch) return null;
        if (reportPhase) onPhase?.('connecting');
        // Canonical project env, injected into the
        // agent-server (+ the CLIs it spawns). Resolved per-session: the
        // dispatcher is shared per-host, so this rides open_session, not the
        // dispatcher's own env. See context/project-env#2.
        const projectEnv = resolveProjectEnv(projectId);
        processGeneration++;
        const channel = ++channelGeneration;
        const handleSessionEvent = sessionEvent(channel);
        const handleDown = () => {
          if (channelGeneration === channel) onExecDown();
        };
        const processConnection = connection.type === 'docker' && downloadTarget ? downloadTarget.writer.config : connection;
        let proc: RemoteProcess | null;
        if (USE_DISPATCHER) {
          // Shared per-host dispatcher: open a session on it (drop-in RemoteProcess).
          const dc = ensureDispatcher(processConnection, cwd, deployResult!, initScript, memorySinks);
          const sid = sessionId ?? randomUUID();
          proc = dc
            ? dc.openSession(sid, cwd, { onTaskEvent, onServerExecution, onHealth, onQueue, onSkillsReloaded, onSessionEvent: handleSessionEvent, onExecDown: handleDown, onMemoryUsage: memorySinks?.session, projectId, ...viewContext, downloadTarget }, projectEnv, provider)
            : null;
        } else {
          proc = await spawnAgentServer(processConnection, cwd, deployResult!, provider, initScript, projectEnv, onTaskEvent, onServerExecution, onHealth, onQueue, onSkillsReloaded, handleSessionEvent, projectId, memorySinks?.session, viewContext, handleDown, downloadTarget);
        }
        if (!proc) return null;
        if (initializationEpoch !== epoch) {
          proc.kill();
          return null;
        }
        if (signal?.aborted) {
          proc.kill();
          throw signal.reason;
        }
        const cancel = () => proc.kill();
        signal?.addEventListener('abort', cancel, { once: true });
        startingProc = proc;
        let ready: boolean;
        try { ready = await proc.awaitReady(); }
        finally {
          if (startingProc === proc) startingProc = null;
          signal?.removeEventListener('abort', cancel);
        }
        signal?.throwIfAborted();
        if (!ready || initializationEpoch !== epoch) {
          proc.kill();
          return null;
        }
        remoteProc = proc;
        lastInitError = null;
        return proc;
      })().catch((err: any) => {
        lastInitError = err?.message ?? String(err);
        log.error('agent-remote', `Init failed: ${lastInitError}`);
        return null;
      });
    }
    const pending = initInFlight;
    return pending.then((proc) => {
      if (!proc && initInFlight === pending) initInFlight = null;
      return proc;
    });
  }

  async function probeCapabilities(
    cwd: string,
    intent?: AgentPrefs,
    reportPhase = true,
  ): Promise<import('./types').ProviderCapabilities> {
    const proc = await ensureProcReady(cwd, reportPhase);
    // 失敗時 throw 而非回空 capabilities — 讓 lifecycle owner 能區分
    // 「真的沒能力」跟「啟動失敗」，並送出正確的 terminal UI state。
    if (!proc) throw new Error(lastInitError ?? 'Failed to start agent-server');
    if (remoteProc !== proc) throw new Error('Agent initialization superseded by session replacement');
    const epoch = initializationEpoch;
    if (initializing?.proc === proc && initializing.epoch === epoch) return initializing.promise;
    const latest = initializationSource?.read();
    if (latest) intent = latest.intent;
    const requestId = `cap-${randomUUID()}`;
    let applied = latest?.worktreePrefs;
    let fallback: string | undefined;
    let needsLogin = false;
    async function initialize() {
      // Antigravity validates the desired options in the authenticated ACP session
      // that will execute the work, including effort options exposed after model selection.
      if (provider !== ANTIGRAVITY_PROVIDER && applied && latest?.appPreferenceKeys?.length) {
        const options = await lookupPreferenceOptions(cwd, applied, AbortSignal.timeout(WORKTREE_PREFS_RPC.TIMEOUT_MS));
        if (remoteProc !== proc || initializationEpoch !== epoch) throw new Error('Agent initialization superseded by session replacement');
        const resolved = resolveChildPreferences(applied, latest.appPreferenceKeys, options);
        applied = resolved.applied;
        fallback = resolved.fallback;
        needsLogin = resolved.authRequired === true;
        intent = { ...intent };
        delete intent.model;
        delete intent.effort;
        Object.assign(intent, applied);
      }
      return requestCapabilities();
    }
    const requestCapabilities = () => new Promise<ProviderCapabilities>((resolve, reject) => {
      const timeout = setTimeout(() => {
        // Fail-loud + fail-closed. A caps RPC that never answers means the
        // agent-server ↔ Copilot CLI/SDK link is unhealthy — and we can't tell
        // "slow listModels" (executions would still work) from "CLI spawn hung"
        // (executions dead too), because ensureClient is shared. REJECT instead of
        // resolving empty caps so the owning surface stays blocked honestly.
        log.warn('agent-remote', `getCapabilities RPC timed out after ${CAPABILITIES_TIMEOUT_MS / 1000}s (${provider}) reqId=${requestId} — rejecting probe (SDK link unhealthy)`);
        cleanup();
        reject(new CapabilitiesTimeoutError());
      }, CAPABILITIES_TIMEOUT_MS);
      const off = proc.onResponse(requestId, 'capabilities', (payload) => {
        cleanup();
        if ((payload as any).error) {
          log.warn('agent-remote', `getCapabilities RPC returned error (${provider}) reqId=${requestId}: ${(payload as any).error} — rejecting probe`);
          reject(new AgentInitializationError((payload as any).error, readInitRecovery((payload as any).recovery)));
          return;
        }
        resolve({
          models: payload.models ?? [],
          permissionModes: payload.permissionModes ?? [],
          permissionControl: payload.permissionControl ?? SHELF_PERMISSION_CONTROL,
          effortLevels: payload.effortLevels ?? [],
          slashCommands: payload.slashCommands ?? [],
          appSkillCommands: payload.appSkillCommands?.available === true ? { available: true } : undefined,
          authMethod: payload.authMethod,
          currentModel: payload.currentModel,
          confirmedPrefs: payload.confirmedPrefs,
          currentEffort: payload.currentEffort,
          currentPermissionMode: payload.currentPermissionMode,
          authRequired: payload.authRequired,
        });
      });
      function cleanup() {
        clearTimeout(timeout);
        off();
        if (cancelCapabilities === cancel) cancelCapabilities = undefined;
      }
      const cancel = () => {
        cleanup();
        reject(new Error('Agent initialization superseded by session replacement'));
      };
      cancelCapabilities = cancel;
      if (reportPhase) onPhase?.('checking-auth');
      try {
        proc.sendLine({ type: 'get_capabilities', provider, cwd, sessionId, intent, requestId,
          appId: getAppInstanceId(), role: latest?.role, worktreePrefs: applied,
          ...(restoreConversation ? { restoreConversation: true } : {}) });
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
    const promise = initialize().then(async caps => {
      if (needsLogin) caps.authRequired = true;
      if (remoteProc !== proc || initializationEpoch !== epoch) throw new Error('Agent initialization superseded by session replacement');
      if (!caps.authRequired) {
        if (latest?.worktreePrefs) {
          for (const key of WORKTREE_PREF_KEYS) {
            const wanted = applied?.[key];
            const current = key === 'model' ? caps.currentModel : caps.currentEffort;
            if (wanted !== undefined && current !== wanted) {
              throw new AgentInitializationError(`The child provider did not confirm ${key} "${wanted}".`, savedPrefRecovery(key, wanted));
            }
          }
          await initializationSource?.confirmWorktreePrefs?.(latest.worktreePrefs, applied, fallback);
          // Do not let the capability report persist display defaults alongside
          // the confirmed Create selection.
          caps.confirmedPrefs = applied;
        }
        if (remoteProc !== proc || initializationEpoch !== epoch) throw new Error('Agent initialization superseded by session replacement');
        if (latest?.worktreePrefs || latest?.role) proc.sendLine({ type: WORKTREE_PREFS_RPC.ACCEPT, requestId });
        initializedProc = proc;
        restoreConversation = false;
      }
      return caps;
    });
    initializing = { proc, epoch, promise };
    const clear = () => { if (initializing?.promise === promise) initializing = null; };
    void promise.then(clear, clear);
    return promise;
  }

  function readyForRequest(cwd: string): Promise<RemoteProcess> {
    if (waking) return waking;
    if (remoteProc && initializedProc === remoteProc && !initializing && !restoreConversation) return Promise.resolve(remoteProc);
    const epoch = initializationEpoch;
    const work = (async () => {
      const proc = await ensureProcReady(cwd);
      if (initializationEpoch !== epoch) throw new Error('Agent initialization superseded by session replacement');
      if (!proc) throw new Error(lastInitError ?? 'Failed to start agent-server');
      const caps = await probeCapabilities(cwd);
      if (remoteProc !== proc || initializationEpoch !== epoch) throw new Error('Agent initialization superseded by session replacement');
      onSessionEvent?.({ type: 'capabilities', caps });
      if (caps.authRequired) {
        onSessionEvent?.({ type: 'auth_required', provider: providerLabel(provider) });
        throw new Error('Agent sign-in is required before sending input');
      }
      initializationSource?.onReady?.();
      return proc;
    })().catch(error => {
      if (waking === work) initializationSource?.onFailure(error);
      throw error;
    });
    waking = work;
    const clear = () => { if (waking === work) waking = undefined; };
    void work.then(clear, clear);
    return work;
  }

  function requestMessageControl<S extends string>(clientMsgId: string, wire: { REQUEST: string; RESPONSE: string; STATUS: Record<string, S>; TIMEOUT_MS: number }, label: string): Promise<{ status: S }> {
    const proc = remoteProc;
    if (!proc) return Promise.reject(new Error(`${label}: agent-server is not running`));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        const error = `${label} confirmation timed out reqId=${requestId} msgId=${clientMsgId}; outcome is unknown`;
        log.warn('agent-remote', error); reject(new Error(error));
      }, wire.TIMEOUT_MS);
      const off = proc.onResponse(requestId, wire.RESPONSE, payload => {
        clearTimeout(timer);
        if (payload.clientMsgId === clientMsgId && typeof payload.error === 'string') { reject(new Error(payload.error)); return; }
        if (payload.clientMsgId !== clientMsgId || !Object.values(wire.STATUS).includes(payload.status)) {
          const error = `Invalid ${label} result reqId=${requestId} msgId=${clientMsgId}`;
          log.error('agent-remote', error); reject(new Error(error)); return;
        }
        resolve({ status: payload.status });
      });
      try { proc.sendLine({ type: wire.REQUEST, requestId, clientMsgId }); }
      catch (error) { clearTimeout(timer); off(); reject(error); }
    });
  }

  async function lookupPreferenceOptions(cwd: string | undefined, draft: WorktreePrefs, signal: AbortSignal, existing?: RemoteProcess) {
    signal.throwIfAborted();
    return await new Promise<WorktreePrefsOptions>((resolve, reject) => {
      let off: (() => void) | undefined;
      const cleanup = () => {
        off?.();
        signal.removeEventListener('abort', cancel);
      };
      const cancel = () => { cleanup(); reject(signal.reason); };
      signal.addEventListener('abort', cancel, { once: true });
      const ready = cwd === undefined ? Promise.resolve(existing) : ensureProcReady(cwd, false, signal);
      void ready.then(proc => {
        signal.throwIfAborted();
        if (!proc) throw new Error(lastInitError ?? 'Failed to start preference discovery');
        const requestId = randomUUID();
        off = proc.onResponse(requestId, WORKTREE_PREFS_RPC.RESULT, payload => {
          cleanup();
          resolve(payload.options);
        });
        proc.sendLine({ type: WORKTREE_PREFS_RPC.QUERY, provider, cwd, requestId,
          appId: getAppInstanceId(), worktreePrefs: draft });
      }).catch(error => {
        cleanup();
        reject(error);
      });
    });
  }

  const backend: ReturnType<typeof createRemoteBackend> = {
    async readCachedWorktreePrefs(model, signal) {
      const proc = initializedProc;
      const unavailable = unavailableWorktreePrefs(ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE);
      if (provider !== ANTIGRAVITY_PROVIDER || !proc || !USE_DISPATCHER) return unavailable;
      const epoch = initializationEpoch;
      const options = await lookupPreferenceOptions(undefined, { model }, signal, proc);
      return epoch === initializationEpoch && proc === initializedProc ? options : unavailable;
    },
    async queryPreferenceOptions(cwd, draft, signal) {
      try {
        return await lookupPreferenceOptions(cwd, draft, signal);
      } finally {
        backend.dispose();
      }
    },
    async checkAuth(cwd: string) {
      // Claude's ensureInit re-runs here because a failed probe isn't cached, so
      // credentials added out-of-app can become visible without restarting Shelf.
      //
      // Drop the provider's live ACP connection FIRST so the probe below respawns
      // and re-reads config-home credentials — an out-of-app login (or one just
      // completed) wrote them to disk, but a running `--acp` process spawned
      // pre-login won't re-read them. Shares the reconnect the login-done path uses.
      // Fire-and-forget; ordered before get_capabilities on the FIFO stdin stream.
      backend.reconnect?.();
      try {
        return await probeCapabilities(cwd, undefined, false);
      } catch (err: any) {
        log.warn('agent-remote', `checkAuth capabilities probe failed (${provider}): ${err?.message ?? String(err)}`);
        if (err instanceof AgentInitializationError) initializationSource?.onFailure(err);
        return null;
      }
    },

    async *query(input: import('./types').AgentBackendRequest, cwd: string, opts?: AgentQueryOptions): AsyncGenerator<AgentEvent> {
      let proc: RemoteProcess;
      const epoch = initializationEpoch;
      try {
        proc = await readyForRequest(cwd);
        if (initializationEpoch !== epoch) throw new Error('Input initialization superseded by session replacement');
      } catch (error) {
        yield { type: 'error', error: error instanceof Error ? error.message : String(error) };
        return;
      }

      // Main-side generates the executionId so we can register the per-execution
      // dispatcher BEFORE sending. Agent-server respects the incoming
      // executionId and tags every outgoing event with it.
      const executionId = `e-${randomUUID().slice(0, 8)}`;

      const userCallback = opts?.canUseTool;
      const permissionHandler: PermissionHandler = (toolUseId, toolName, input, constraints) => {
        // Fire-and-forget — resolve_permission round-trips back to the
        // dispatcher which delivers the canUseTool answer asynchronously.
        (async () => {
          if (!userCallback) {
            proc.sendLine({ type: 'resolve_permission', sid: sessionId, toolUseId, allow: true });
            return;
          }
          const result = await userCallback(toolUseId, toolName, input, constraints);
          proc.sendLine({
            type: 'resolve_permission',
            sid: sessionId,
            toolUseId,
            allow: result.behavior === 'allow',
            message: result.behavior === 'deny' ? result.message : undefined,
            scope: result.behavior === 'allow' ? result.scope : undefined,
          });
        })();
      };

      // Pre-register so events for this execution have a destination from the
      // get-go. Without pre-registration there's a tiny window between
      // sendLine and registerExecution where agent-server's first response
      // could arrive and get dropped as "unknown execution".
      opts?.onExecution?.(executionId);
      if (input.invocation && (!proc.registerSkillValidation || !opts?.validateSkillInvocation)) throw new Error('Skill invocation validation channel is unavailable');
      const events = proc.registerExecution(executionId, permissionHandler, opts?.observeContent);
      const validationEpoch = initializationEpoch;
      const offValidation = input.invocation ? proc.registerSkillValidation!(executionId, raw => {
        if (!validSkillValidationRequest(raw)) { log.error('agent-remote', `malformed skill validation executionId=${executionId}`); return; }
        const request = raw;
        void (async () => {
          let result = remoteProc === proc && initializationEpoch === validationEpoch
            ? await opts!.validateSkillInvocation!(request)
            : { ok: false as const, code: SCE.CHANGED, error: 'Agent process changed' };
          if (remoteProc !== proc || initializationEpoch !== validationEpoch) result = { ok: false, code: SCE.CHANGED, error: 'Agent process changed during validation' };
          if (!result.ok) log.warn('agent-remote', `skill validation rejected bindingId=${request.invocation.bindingId} executionId=${executionId} msgId=${request.msgId}: ${result.error}`);
          proc.sendLine({ type: SI.RESULT, requestId: request.requestId, executionId, msgId: request.msgId, bindingId: request.invocation.bindingId, ...result });
        })().catch(error => {
          log.error('agent-remote', `skill validation failed executionId=${executionId}: ${String(error)}`);
          try { proc.sendLine({ type: SI.RESULT, requestId: request.requestId, executionId, msgId: request.msgId, bindingId: request.invocation.bindingId, ok: false, code: SCE.CHANGED, error: 'Skill validation failed' }); }
          catch (writeError) { log.error('agent-remote', `skill validation reply failed: ${String(writeError)}`); }
        });
      }) : undefined;
      try {

      // Input never replays configuration; init and explicit edits own it.
      proc.sendLine({
        type: 'send',
        executionId,
        provider,
        inputMessage: input.inputMessage,
        invocation: input.invocation,
        shellResults: input.shellResults,
        cwd,
        sessionId,
        resume: opts?.resume,
        configEdit: input.configEdit,
        // Keep the existing queue projection; no acceptance protocol change.
        clientMsgId: opts?.clientMsgId,
        // Names this app's projected skills dir (~/.shelf/apps/<appId>/skills)
        // for the provider to point its SDK at. See #70.
        appId: getAppInstanceId(),
      });

      opts?.onSubmitted?.();
      yield* events;
      } finally { offValidation?.(); }
    },

    async stop() {
      const proc = remoteProc;
      if (!proc) throw new Error('agent stop failed: agent-server is not running');
      const requestId = `stop-${randomUUID().slice(0, 8)}`;
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => { clearTimeout(timer); offResult(); };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Agent stop confirmation timed out after ${STOP_CONFIRM_TIMEOUT_MS / 1000}s`));
        }, STOP_CONFIRM_TIMEOUT_MS);
        const offResult = proc.onResponse(requestId, 'stop_result', (payload) => {
          cleanup();
          if (payload.ok === true) {
            resolve();
          } else {
            const error = typeof payload.error === 'string' ? payload.error : 'agent stop was not confirmed';
            log.error('agent-remote', `stop RPC failed reqId=${requestId}: ${error}`);
            reject(new Error(error));
          }
        });
        try { proc.sendLine({ type: 'stop', requestId }); }
        catch (error) { cleanup(); reject(error); }
      });
    },

    async stopTask(taskId: string) {
      // Fire-and-forget: agent-server forwards to the provider; the resulting
      // 'stopped' task_notification flows back over the task_event lane.
      if (remoteProc) {
        remoteProc.sendLine({ type: 'stop_task', sid: sessionId, taskId });
      }
    },

    async wake(cwd) { await readyForRequest(cwd); },

    canHibernate() {
      const proc = remoteProc;
      if (!proc || cancelControl || controlUncertain) return Promise.resolve(false);
      const generation = processGeneration;
      const requestId = randomUUID();
      return new Promise<boolean>(resolve => {
        const finish = (safe: boolean) => {
          clearTimeout(timer);
          off();
          resolve(safe && processGeneration === generation && remoteProc === proc && !cancelControl && !controlUncertain);
        };
        const off = proc.onResponse(requestId, IDLE_TEARDOWN.RESULT, payload => finish(payload.safe === true));
        const timer = setTimeout(() => finish(false), IDLE_TEARDOWN.TIMEOUT_MS);
        try { proc.sendLine({ type: IDLE_TEARDOWN.CHECK, requestId }); }
        catch { finish(false); }
      });
    },

    async configure(request, progress) {
      if (!validConfigControl(request)) throw new Error('Invalid session configuration request');
      request = { requestId: request.requestId, key: request.key, value: request.value };
      const epoch = initializationEpoch;
      const generation = processGeneration;
      const proc = remoteProc;
      if (!proc || initializedProc !== proc || initializing) throw new Error('Session configuration requires an initialized session');
      if (cancelControl || controlUncertain) throw new Error('Session configuration is pending or uncertain; reconnect if needed');
      return new Promise<ConfigControlUpdate>(resolve => {
        let off = () => {};
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        const finish = (update: ConfigControlUpdate) => {
          if (settled) return;
          settled = true; off(); clearTimeout(timer); cancelControl = undefined;
          if (update.state === CC.STATE.UNCERTAIN) controlUncertain = { epoch: generation, update };
          resolve(update);
        };
        const uncertain = (error: string) => {
          log.warn('agent-remote', `${error} requestId=${request.requestId}`);
          finish({ ...request, state: CC.STATE.UNCERTAIN, error });
        };
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => uncertain('Configuration response was not confirmed; reconnect before continuing. Do not automatically resend.'), CC.APPLY_TIMEOUT_MS + 5000); };
        const listen = () => { off = proc.onResponse(request.requestId, CC.RESPONSE, payload => {
          log.debug('config-control', `response requestId=${request.requestId} state=${payload.state}`);
          if (remoteProc !== proc || initializationEpoch !== epoch) { uncertain('Configuration session was replaced'); return; }
          if (payload.key !== request.key || payload.value !== request.value || !Object.values(CC.STATE).includes(payload.state)) { uncertain('Invalid configuration response'); return; }
          const update: ConfigControlUpdate = { ...request, state: payload.state, ...(typeof payload.error === 'string' ? { error: payload.error } : {}) };
          if (isConfigControlPending(update.state)) {
            clearTimeout(timer);
            if (update.state === CC.STATE.APPLYING) arm();
            listen(); progress(update);
          } else finish(update);
        }); };
        cancelControl = () => uncertain('Configuration session closed or replaced; application outcome is unknown');
        listen(); arm();
        try { proc.sendLine({ type: CC.REQUEST, ...request }); }
        catch (error) { uncertain(String(error)); }
      });
    },

    cancelQueued: clientMsgId => requestMessageControl(clientMsgId, C, 'queue cancellation'),
    interruptWork: clientMsgId => requestMessageControl(clientMsgId, W, 'work interrupt'),

    reloadSkills() {
      // Fire-and-forget: agent-server asks every live provider session to
      // re-scan its app-skill dir so an app-level skill edit lands without
      // reconnect. No-op if the process isn't up. See DECISIONS (skill reload).
      if (remoteProc) {
        remoteProc.sendLine({ type: SKILL_RELOAD.REQUEST });
      }
    },

    reconnect() {
      invalidateInitialization();
      // Fire-and-forget: tell the agent-server to drop this provider's live ACP
      // connection so the next caps probe / execution respawns and re-reads config-home
      // credentials (post-login re-init, Gap C). No-op if the process isn't up (the
      // first spawn will already be post-login). Ordered before any following
      // get_capabilities on the FIFO stream, so the respawn is authenticated.
      if (remoteProc) {
        remoteProc.sendLine({ type: 'reconnect', provider, sid: sessionId });
      }
    },

    dispose() {
      channelGeneration++;
      processGeneration++;
      restoreConversation ||= initializedProc !== null;
      waking = undefined;
      invalidateInitialization();
      startingProc?.kill();
      startingProc = null;
      if (remoteProc) {
        remoteProc.kill();
        remoteProc = null;
      }
      initInFlight = null; // so a later ensureProcReady re-spawns instead of returning the dead proc
    },

    clearContext() {
      if (sessionId && remoteProc) {
        remoteProc.sendLine({ type: 'clear_context', sessionId });
      }
    },

    async clearStoredContext(cwd: string) {
      const proc = await ensureProcReady(cwd);
      if (!proc || !sessionId) throw new Error('Could not open agent-server to clear the saved context');
      proc.sendLine({ type: 'clear_context', sessionId });
    },

    startLogin(cwd: string) {
      // Ensure the agent-server is up (login may be the FIRST thing the user does
      // on a fresh, unauthenticated tab), then fire the command. The resulting
      // auth_login_prompt / auth_login_done flow back via onSessionEvent. On init
      // failure, surface a done(ok:false) so the UI doesn't hang on "waiting".
      void ensureProcReady(cwd).then((proc) => {
        if (!proc) {
          onSessionEvent?.({ type: 'auth_login_done', provider, ok: false, error: lastInitError ?? 'Failed to start agent-server' });
          return;
        }
        proc.sendLine({ type: 'start_login', provider, cwd, sid: sessionId });
      });
    },

    cancelLogin() {
      if (remoteProc) {
        remoteProc.sendLine({ type: 'cancel_login', provider, sid: sessionId });
      }
    },
    submitLoginCode(attemptId, code) {
      if (provider !== ANTIGRAVITY_PROVIDER || !remoteProc) return false;
      remoteProc.sendLine({ type: ANTIGRAVITY.submitLoginCode, sid: sessionId, attemptId, value: code });
      return true;
    },

    resolvePicker(pickerId: string, payload: PickerResolvePayload) {
      if (!remoteProc) return;
      remoteProc.sendLine({ type: 'resolve_picker', sid: sessionId, pickerId, payload });
    },

    async getCapabilities(
      cwd: string,
      intent?: AgentPrefs,
    ) {
      return probeCapabilities(cwd, intent, true);
    },

    refreshAccountQuota() {
      if (provider !== CODEX_PROVIDER && provider !== COPILOT_PROVIDER && provider !== ANTIGRAVITY_PROVIDER) return;
      if (!remoteProc || initializedProc !== remoteProc) return;
      try {
        remoteProc.sendLine({ type: ACCOUNT_QUOTA_WIRE.REFRESH, provider, appId: getAppInstanceId() });
      } catch (error) {
        log.warn('agent-remote', `Could not request account quota (${provider}): ${String(error)}`);
      }
    },

    async readTaskOutput(taskId: string): Promise<string> {
      // Reuse the already-running session process — don't spawn just to read a
      // log. The panel only shows tasks after a execution ran, so remoteProc is set.
      const proc = remoteProc;
      if (!proc) throw new Error('agent-server not running');
      const requestId = `tout-${randomUUID().slice(0, 8)}`;
      return new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('read_task_output timed out')), 15000);
        proc.onResponse(requestId, 'task_output', (payload) => {
          clearTimeout(timeout);
          if (payload.error) reject(new Error(payload.error));
          else resolve(payload.content ?? '');
        });
        proc.sendLine({ type: 'read_task_output', provider, taskId, requestId });
      });
    },
  };

  return backend;
}

function getAppVersion(): string {
  return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf-8')).version;
}

function getLocalBundlePath(): string {
  const version = getAppVersion();
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'agent-server', version, 'index.mjs');
  }
  return path.join(app.getAppPath(), 'dist', 'agent-server', version, 'index.mjs');
}

/**
 * The local agent-server bundle is required both to spawn (local run) and to
 * ship (remote deploy). When it's missing the raw failure is a cryptic node
 * MODULE_NOT_FOUND deep inside a spawned process, surfaced to the user only as
 * a generic "Failed to start agent-server". The commonest cause is a STALE
 * PACKAGED APP: the version was bumped but the app wasn't repackaged, so
 * `agent-server/<newVersion>/index.mjs` doesn't exist next to the old binary.
 * fail-loud with the version, the resolved path, and the concrete next step so
 * nobody has to read the logger to understand it.
 */
export function agentBundleMissingMessage(indexPath: string): string {
  const version = getAppVersion();
  const hint = app.isPackaged
    ? 'the app package is out of date — reinstall or rebuild it (npm run dist)'
    : 'run: node src/agent-server/build.mjs';
  return `Agent-server ${version} bundle not found at ${indexPath} — ${hint}`;
}

/** Deployment sequencing stays here; every target operation belongs to the connector. */
interface RemoteOps {
  base: string;
  exec(cmd: string): Promise<string>;
  copyIn(localPath: string, remotePath: string): Promise<void>;
}

async function remoteOps(connection: Connection): Promise<RemoteOps> {
  const connector = createConnector(connection);
  const base = await connector.resolveHomePath();
  return {
    base,
    exec: async (cmd) => (await connector.exec(base, cmd)).stdout,
    copyIn: (localPath, remotePath) => connector.copyFile(localPath, remotePath),
  };
}

/** One round-trip: list which deploy files + sentinel already exist on the target. */
async function readRemoteInventory(ops: RemoteOps, root: string, expected: DeployFile[]): Promise<RemoteInventory> {
  // List the root and test membership — do NOT use a remote `for f in …; echo $f`
  // loop. Over WSL's `wsl.exe -- sh -c <cmd>` the loop variable comes back EMPTY
  // (`$f` expands to nothing), so every file looked absent and `needsDeploy` was
  // always true → a full ~215MB redeploy on every connect. `ls -a` carries no
  // remote shell variable and is known to survive wsl.exe. `|| true` keeps exit 0
  // on a fresh target whose root doesn't exist yet (ls would otherwise non-zero
  // and make ops.exec throw).
  const nestedChecks = expected
    .filter((f) => f.includes('/'))
    .map((f) => `test -f ${shellSingleQuote(`${root}/${f}`)} && printf '%s\\n' '${f}' || true`)
    .join('; ');
  const out = await ops.exec(`ls -a ${shellSingleQuote(root)} 2>/dev/null || true; ${nestedChecks}`);
  const present = new Set(out.split('\n').map((s) => s.trim()).filter(Boolean));
  const files: Partial<Record<DeployFile, boolean>> = {};
  for (const f of expected) files[f] = present.has(f);
  return { sentinel: present.has(DEPLOYED_SENTINEL), files };
}

type PrepareProviderRuntime = (
  cacheRoot: string,
  target: RuntimeTarget,
  expected: readonly DeployFile[],
  sources: Partial<Record<DeployFile, string>>,
) => Promise<void>;

const prepareProviderRuntime = {
  [AGENT_RUNTIME_KIND.CLAUDE]: async (cacheRoot, target, _expected, sources) => {
    sources.claude = await ensureClaudeCached(cacheRoot, target, CLAUDE_SDK_VERSION);
  },
  [AGENT_RUNTIME_KIND.COPILOT]: async (cacheRoot, target, _expected, sources) => {
    sources.copilot = await ensureCopilotCached(cacheRoot, target, COPILOT_CLI_VERSION);
  },
  [AGENT_RUNTIME_KIND.CODEX]: async (cacheRoot, target, expected, sources) => {
    const sourceNodeModules = app.isPackaged
      ? path.join(process.resourcesPath, 'codex-cli', 'node_modules')
      : path.join(app.getAppPath(), 'node_modules');
    const nativeDir = await ensureCodexNativeCached(cacheRoot, target, CODEX_CLI_VERSION);
    for (const file of expected) {
      if (file === 'node' || file === 'index.mjs') continue;
      const rel = file.replace(/^codex-cli\/node_modules\//, '');
      sources[file] = rel.startsWith('@openai/codex-linux-')
        ? path.join(nativeDir, rel.slice(`@openai/codex-linux-${target.arch}/`.length))
        : path.join(sourceNodeModules, rel);
    }
  },
} satisfies Record<AgentRuntimeKind, PrepareProviderRuntime>;

/**
 * Probe the target, prepare its Node and provider payload, and copy missing files
 * to the versioned root. Write the deployment sentinel after copies and chmod.
 */
async function deploySelfContained(
  ops: RemoteOps,
  providerBin: ProviderRuntimeBinding,
): Promise<DeployResult> {
  const version = getAppVersion();
  const root = deployRoot(ops.base, version);

  // Probe arch+libc (throws UnsupportedTargetError on unknown arch/libc).
  const target = detectTargetFromProbe(await ops.exec(TARGET_PROBE_CMD));
  const isMusl = target.libc === 'musl';

  // glibc → run on the Node we ship (<root>/node). musl → run on the remote's
  // own node (no official musl Node to ship), gated on a minimum version.
  let nodeBin: string;
  if (isMusl) {
    const ver = (await ops.exec('node --version 2>/dev/null || true')).trim();
    if (!ver) {
      throw new Error(
        `Remote (${targetId(target)}) has no node on PATH. Install Node ${REMOTE_NODE_RANGE}, or use a glibc remote (we ship Node there).`,
      );
    }
    if (!isRemoteNodeSupported(ver)) {
      throw new Error(`Remote node ${ver} is unsupported (${targetId(target)} uses the remote's node; needs ${REMOTE_NODE_RANGE}).`);
    }
    nodeBin = 'node';
  } else {
    nodeBin = `${root}/node`;
  }
  const result: DeployResult = { nodeBin, indexPath: `${root}/index.mjs` };

  // Codex has no supported musl runtime. Compute the manifest before cache or
  // transfer work so Alpine fails with its own actionable diagnosis.
  const expected = deployFilesForTarget(target.libc, target.arch, providerBin);
  const inv = await readRemoteInventory(ops, root, expected);
  if (!needsDeploy(inv, expected)) {
    log.info('agent-remote', `agent-server already deployed at ${root} (${targetId(target)}, ${providerBin})`);
    return result;
  }

  // Cache root defaults to userData; SHELF_RUNTIME_CACHE_DIR lets E2E (which
  // uses a throwaway userData per run) reuse downloads across runs.
  const cacheRoot = process.env.SHELF_RUNTIME_CACHE_DIR || app.getPath('userData');
  const indexLocal = getLocalBundlePath();
  if (!fs.existsSync(indexLocal)) throw new Error(agentBundleMissingMessage(indexLocal));
  // Only the files this target+provider ships (musl omits node; binary = provider).
  const sources: Partial<Record<DeployFile, string>> = { 'index.mjs': indexLocal };
  if (!isMusl) sources.node = await ensureNodeCached(cacheRoot, target);
  if (providerBin !== null) {
    await prepareProviderRuntime[providerBin](cacheRoot, target, expected, sources);
  }

  await ops.exec(`mkdir -p ${shellSingleQuote(root)}`);
  for (const f of missingFiles(inv, expected)) {
    const parent = path.posix.dirname(f);
    if (parent !== '.') await ops.exec(`mkdir -p ${shellSingleQuote(`${root}/${parent}`)}`);
    await ops.copyIn(sources[f]!, `${root}/${f}`);
  }
  // Exec bits on what we shipped (node only for glibc; the provider binary).
  const execBits = executableDeployFiles(target.libc, expected, providerBin)
    .map((file) => `${root}/${file}`);
  if (execBits.length > 0) await ops.exec(`chmod +x ${execBits.map(shellSingleQuote).join(' ')}`);
  await ops.exec(`touch ${shellSingleQuote(`${root}/${DEPLOYED_SENTINEL}`)}`); // completion marker — last
  log.info('agent-remote', `Deployed agent-server to ${root} (${targetId(target)}, ${isMusl ? 'remote node' : 'own node'})`);

  // Best-effort: drop the pre-R1 flat orphan (`index.mjs`/`index.js` directly
  // under agent-server/). Stale VERSION dirs are NO LONGER deleted here — the
  // old "delete every dir but the current version" loop thrashed when two apps
  // on different versions shared a remote (each deploy nuked the other's in-use
  // version → re-deploy → re-nuke). Version reclamation now runs in agent-server
  // at startup via the heartbeat-lease sweep (src/agent-server/cleanup.ts; #70/§5.9),
  // which never deletes a version another live agent-server is using.
  try {
    const dir = agentServerDir(ops.base);
    await ops.exec(`rm -f "${dir}/index.mjs" "${dir}/index.js" 2>/dev/null; true`);
  } catch (err: any) {
    log.info('agent-remote', `flat-orphan cleanup skipped: ${err?.message ?? err}`);
  }
  return result;
}

const skillSyncs = new Map<string, Promise<void>>();

function removeRemoteSkillProjection(quotedDir: string): string {
  // find does not follow symlinks. Only directories need write permission for
  // removal, so file modes (including any external hard links) stay untouched.
  return `([ ! -d ${quotedDir} ] || [ -L ${quotedDir} ] || find ${quotedDir} -type d -exec chmod u+w {} +) && rm -rf ${quotedDir}`;
}

function changeRemoteProjectionRoot(quotedDir: string, mode: 'u+w' | 'a-w'): string {
  return `if [ -d ${quotedDir} ] && [ ! -L ${quotedDir} ]; then chmod ${mode} ${quotedDir}; fi`;
}

function restoreRemoteSkillProjection(target: string, previous: string): string {
  return [
    `${removeRemoteSkillProjection(target)} && if [ -e ${previous} ] || [ -L ${previous} ]; then`,
    `  if mv ${previous} ${target}; then`,
    `    ${changeRemoteProjectionRoot(target, 'a-w')} || { mv ${target} ${previous}; exit 1; }`,
    '  else',
    '    exit 1',
    '  fi',
    'fi',
  ].join('\n');
}

function replaceRemoteSkillProjection(target: string, staging: string, previous: string): string {
  return [
    `if [ -e ${target} ] || [ -L ${target} ]; then`,
    `  if ! { ${changeRemoteProjectionRoot(target, 'u+w')} && mv ${target} ${previous}; }; then`,
    `    ${changeRemoteProjectionRoot(target, 'a-w')}`,
    "    printf '%s\\n' 'could not retain previous skill projection' >&2",
    '    exit 1',
    '  fi',
    'fi',
    `if ! { mv ${staging} ${target} && chmod a-w ${target}; }; then`,
    `  if ! { ${restoreRemoteSkillProjection(target, previous)}; }; then`,
    "    printf '%s\\n' 'could not restore previous skill projection' >&2",
    '  fi',
    "  printf '%s\\n' 'could not publish staged skill projection' >&2",
    '  exit 1',
    'fi',
  ].join('\n');
}

/** Serialize deploy and live refresh on the same target's staging directory. */
async function syncSkillsToRemote(connection: Connection, ops: RemoteOps, appId: string): Promise<void> {
  const key = JSON.stringify([connectionScopeKey(connection), ops.base, appId]);
  const prior = skillSyncs.get(key);
  const ready = prior?.catch(() => {}) ?? Promise.resolve();
  const sync = ready.then(() => publishRemoteSkillProjection(connection, ops, appId));
  skillSyncs.set(key, sync);
  try {
    await sync;
  } finally {
    if (skillSyncs.get(key) === sync) skillSyncs.delete(key);
  }
}

async function publishRemoteSkillProjection(connection: Connection, ops: RemoteOps, appId: string): Promise<void> {
  const src = skillsSourceRoot();
  if (!fs.existsSync(src)) return;
  const files = listSkillFilesRel(src);
  const hash = hashSkillsTree(src);
  const target = composeRemotePath(ops.base, shelfPlacement(ShelfFileTypeSkill, { appId }).rel);
  const targetArg = shellSingleQuote(target);
  const synced = (await ops.exec(`find ${targetArg} -prune -type d ! -perm -0200 ! -perm -0020 ! -perm -0002 `
    + `-exec cat ${shellSingleQuote(`${target}/.synced`)} \\; 2>/dev/null || true`)).trim();
  const previousArg = shellSingleQuote(target + SKILL_PROJECTION_BACKUP_SUFFIX);
  if (synced) {
    // The marker is accepted only after the root is protected. Any previous
    // tree left behind at this point belongs to a completed publication.
    await ops.exec(removeRemoteSkillProjection(previousArg));
  } else {
    await ops.exec(`if [ -e ${previousArg} ] || [ -L ${previousArg} ]; then ${restoreRemoteSkillProjection(targetArg, previousArg)}; fi`);
  }
  if (synced === hash) return;

  const staging = target + SKILL_PROJECTION_STAGING_SUFFIX;
  const stagingArg = shellSingleQuote(staging);
  const heartbeat = shellSingleQuote(`${path.posix.dirname(target)}/.heartbeat`);
  await ops.exec(`${removeRemoteSkillProjection(stagingArg)} && mkdir -p ${stagingArg} && touch ${heartbeat}`);
  await transportPutDir(connection, {
    type: ShelfFileTypeSkill,
    context: { appId },
    staging: true,
    files: files.map((rel) => ({ rel, localPath: path.join(src, rel) })),
  });
  const executableFiles = files.filter((rel) => isExecutableSkillFile(path.join(src, rel)));
  for (const rel of executableFiles) {
    await ops.exec(`chmod u+x ${shellSingleQuote(`${staging}/${rel}`)}`);
  }
  if (hashSkillsTree(src) !== hash) throw new Error('skill source changed during transfer');
  await ops.exec(`printf %s '${hash}' > ${shellSingleQuote(`${staging}/.synced`)} && `
    + `find ${stagingArg} -mindepth 1 \\( -type d -o -type f \\) -exec chmod a-w {} +`);
  await ops.exec(replaceRemoteSkillProjection(targetArg, stagingArg, previousArg));
  try {
    await ops.exec(removeRemoteSkillProjection(previousArg));
  } catch (error) {
    log.warn('agent-remote', `skills projection cleanup failed: ${error}`);
  }
  log.info('agent-remote', `Synced ${files.length} skill file(s) to ${target}`);
}

/**
 * Re-mirror the app-level skills onto one already-connected remote, out of band
 * from a tab open (which is when the deploy path normally syncs). Called by the
 * skills-changed pipeline (agent/index.ts subscriber) so an edit reaches live
 * remote agents without reopening the tab. A failure rejects so the caller
 * can skip reload. Local projects synchronously through projectSkillsLocal.
 */
export async function syncSkillsForConnection(connection: Connection): Promise<void> {
  if (connection.type === 'local') return;
  const ops = await remoteOps(connection);
  await syncSkillsToRemote(connection, ops, getAppInstanceId());
}

/**
 * Local agent-server runs on ELECTRON's OWN embedded Node — spawn the app
 * binary (`process.execPath`) with `ELECTRON_RUN_AS_NODE=1`, which makes it
 * behave as a plain Node process. This removes any dependency on a system
 * `node` (Windows users needn't install one) and pins the runtime version to
 * Electron's bundled Node, not the user's box. See deployment#4.
 */
export function localNodeExec(): { nodeBin: string; env: Record<string, string> } {
  return { nodeBin: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

/**
 * The SINGLE choke point for every LOCAL `process.execPath` spawn in the main
 * process. It always merges `localNodeExec().env` (ELECTRON_RUN_AS_NODE=1) so the
 * app binary runs as plain Node instead of booting a SECOND Electron window.
 *
 * Both local spawn paths — the per-tab agent-server (spawnAgentServer) and the
 * shared dispatcher (spawnDispatcherProc) — MUST route through here. Regression:
 * the dispatcher path once set its env from `getShellEnv()` alone and forgot the
 * flag, which spawned a duplicate app window on connect. Centralizing makes that
 * class of bug unrepresentable. Guarded by remote.test.ts. (ssh/docker/wsl never
 * spawn process.execPath — they run a deployed remote node — so they must NOT and
 * do NOT go through here.)
 */
export function spawnLocalNode(nodeBin: string, args: string[], cwd: string, projectEnv: EnvMap = {}, provider?: AgentProvider): ChildProcess {
  // Project env merges onto the login-shell env (PATH-merge, reserved dropped);
  // localNodeExec().env is applied LAST so ELECTRON_RUN_AS_NODE can't be overridden.
  // Only the per-tab agent-server passes projectEnv — the shared local dispatcher
  // is per-HOST, so its per-session env rides open_session (applied in dispatcher.ts).
  // Antigravity applies its separate project map when launching agy.
  return createConnector({ type: 'local' }).spawnProcess({
    executable: nodeBin, args, cwd, env: provider === ANTIGRAVITY_PROVIDER ? {} : projectEnv,
    requiredEnv: {
      ...localNodeExec().env, ...agentTestEnv(),
      // The local dispatcher also needs this flag before it spawns provider execs.
      [ANTIGRAVITY.manualLoginEnvKey]: app.isPackaged ? '0' : '1',
      ...(provider === ANTIGRAVITY_PROVIDER ? { [ANTIGRAVITY.projectEnvKey]: JSON.stringify(projectEnv) } : {}),
    },
  });
}

async function deployAgentServer(connection: Connection, provider: AgentProvider): Promise<DeployResult> {
  if (provider === ANTIGRAVITY_PROVIDER) {
    const artifact = assertAntigravityPlatformSupport(connection.type, process.platform, process.arch);
    if (process.env.SHELF_TEST_MODE !== '1') await ensureAntigravityCached(antigravityRoot(getAppInstanceId()), artifact);
  }
  // local: run on Electron's embedded Node (see localNodeExec) — no system-node
  // dependency, version pinned to Electron. Local skills go through
  // projectSkillsLocal (agent/index.ts), not here.
  if (connection.type === 'local') {
    const indexPath = getLocalBundlePath();
    // Pre-flight the bundle (the remote path already does — see deploySelfContained).
    // Without this, a stale package's missing bundle only shows up as node's
    // MODULE_NOT_FOUND at spawn → generic "Failed to start agent-server" (deployment#5).
    if (!fs.existsSync(indexPath)) throw new Error(agentBundleMissingMessage(indexPath));
    return { nodeBin: localNodeExec().nodeBin, indexPath };
  }
  // Exhaustive registry-owned runtime kind: no provider may fall through to a
  // different binary/runtime under a misleading error.
  const providerBin = AGENT_PROVIDERS[provider].bin;
  // ssh / docker / wsl: ship our own runtime + provider binary, then mirror the
  // app-level skills onto the remote (#70/§5.7) so the remote agent loads them.
  const ops = await remoteOps(connection);

  const result = await deploySelfContained(ops, providerBin);
  // Hold the app-dir lease up front so the agent-server startup sweep doesn't
  // reclaim it before the first heartbeat — UNCONDITIONALLY, not contingent on
  // skills existing (syncSkillsToRemote only touches it when there are skills, so
  // an MCP-only app would otherwise lose its just-placed config to the sweep).
  const appDir = `${ops.base}/.shelf/apps/${getAppInstanceId()}`;
  try { await ops.exec(`mkdir -p "${appDir}"; touch "${appDir}/.heartbeat"`); } catch (error) { log.warn('agent-remote', `app lease update failed: ${error instanceof Error ? error.message : String(error)}`); }
  try {
    await syncSkillsToRemote(connection, ops, getAppInstanceId());
  } catch (error) {
    log.warn('agent-remote', `skills sync failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Place the app-level MCP config too (new type-declared transport, not RemoteOps).
  // The link is established here, so the transport's ssh calls reuse the
  // ControlMaster. Best-effort — never fails the deploy.
  try {
    await syncMcpForConnection(connection);
  } catch (err: any) {
    log.info('agent-remote', `mcp sync skipped: ${err?.message ?? err}`);
  }
  return result;
}

async function spawnAgentServer(
  connection: Connection,
  cwd: string,
  deploy: DeployResult,
  provider: AgentProvider,
  initScript?: string,
  projectEnv: EnvMap = {},
  onTaskEvent?: (ev: TaskEvent) => void,
  onServerExecution?: (executionId: string, events: AsyncGenerator<AgentEvent>) => void,
  onHealth?: (health: ConnectionHealth) => void,
  onQueue?: (items: AgentQueueItem[]) => void,
  onSkillsReloaded?: (ok: boolean, error?: string) => void,
  onSessionEvent?: (event: AgentEvent) => void,
  projectId?: string,
  onMemoryUsage?: (report: MemoryUsageReport) => void,
  viewContext?: Pick<AppToolContext, 'agentViewId' | 'agentTabId' | 'consultationId' | 'provider'>,
  onDown?: () => void,
  downloadTarget?: AppToolContext['downloadTarget'],
): Promise<RemoteProcess | null> {
  const proc = spawnDeployedProcess(connection, cwd, deploy, false, initScript, projectEnv, provider);
  return wrapProcess(proc, onTaskEvent, onServerExecution, onHealth, onQueue, onSkillsReloaded, onSessionEvent, projectId, onMemoryUsage, viewContext, onDown, downloadTarget);
}

/** Test mode and Electron runtime selection are agent startup semantics. */
function agentTestEnv(): EnvMap {
  return process.env.SHELF_TEST_MODE ? { SHELF_TEST_MODE: process.env.SHELF_TEST_MODE } : {};
}

function spawnDeployedProcess(
  connection: Connection, cwd: string, deploy: DeployResult, dispatcher: boolean,
  initScript?: string, projectEnv: EnvMap = {}, provider?: AgentProvider,
): ChildProcess {
  const args = [deploy.indexPath, ...(dispatcher ? ['--role=dispatcher'] : [])];
  if (connection.type === 'local') return spawnLocalNode(deploy.nodeBin, args, cwd, projectEnv, provider);
  // SSH hosts can outlive the client; the watchdog is agent policy, not transport policy.
  if (connection.type === 'ssh') {
    const idleMin = connection.idleShutdownMinutes ?? 5;
    if (idleMin > 0) args.push(`--idle-shutdown-min=${idleMin}`);
  }
  const request: ProcessRequest = {
    executable: deploy.nodeBin, args, env: projectEnv,
    requiredEnv: agentTestEnv(),
    // The dispatcher opens each child in its own cwd. On the direct path,
    // start the executor there so providers that inherit process.cwd see it.
    ...(!dispatcher ? { cwd } : {}),
    // SSH alone has the existing init-script hook.
    ...(connection.type === 'ssh' ? { initScript } : {}),
  };
  return createConnector(connection).spawnProcess(request);
}

// Heartbeat send interval. Env override (ms) lets E2E drive the lease/health
// loop fast without waiting a real minute; prod uses the §5.9 default (1m).
const HEARTBEAT_INTERVAL_MS = Number(process.env.SHELF_HEARTBEAT_INTERVAL_MS) || DEFAULT_HEALTH_THRESHOLDS.intervalMs;
// Grace for agent-server to run its async normal-closure shutdown (reap detached
// tasks → dispose → self-exit) before we force-kill. Longer than the agent-server
// reap timeout (REAP_TIMEOUT_MS) so it normally exits on its own first.
const SHUTDOWN_GRACE_MS = 3000;

// ── Dispatch-layering (group D3): shared per-host dispatcher path ────────────
// DEFAULT ON. Flipped after E2E + real-dev verification on the LOCAL transport
// with BOTH providers (Copilot + Claude) across all robustness paths (reconnect,
// hung-detection, close/reopen, dispatcher-death recovery). `SHELF_USE_DISPATCHER=0`
// is the escape hatch back to the per-tab path (spawnAgentServer/wrapProcess), kept
// until a later cleanup removes it. CAVEAT: ssh/docker/wsl transports have NOT yet
// been exercised on this path (E2E is fake+local) — the `=0` fallback is the safety
// net if a remote-transport issue surfaces. See the feature note.
const USE_DISPATCHER = process.env.SHELF_USE_DISPATCHER !== '0';

// Shared per-host dispatcher connections. Ref-counted: the last session's close
// fires onEmpty → arm an idle-teardown GRACE window; a reopen within it reuses the
// warm dispatcher + its model cache (F-b, ControlPersist-style). 120s << the 24h
// cleanup-reclaim threshold, so no dispatcher lease-touch is needed.
interface DispEntry { conn: DispatcherConnection; grace?: NodeJS.Timeout; }
const dispatchers = new Map<string, DispEntry>();
const DISPATCHER_GRACE_MS = Number(process.env.SHELF_DISPATCHER_GRACE_MS) || 120_000;

/** Adapt a spawned child process to the DispatcherProc the connection drives. */
function childToDispatcherProc(child: ChildProcess): DispatcherProc {
  let buf = '';
  return {
    writeLine: (line) => { child.stdin?.write(line + '\n'); },
    onLine: (cb) => {
      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const l of lines) if (l.trim()) cb(l);
      });
    },
    onExit: (cb) => { child.on('exit', (code) => cb(code)); },
    kill: () => { child.stdin?.end(); child.kill(); },
  };
}

/** The shared dispatcher and direct fallback use the same connector boundary. */
export function spawnDispatcherProc(connection: Connection, cwd: string, deploy: DeployResult, initScript?: string): ChildProcess {
  return spawnDeployedProcess(connection, cwd, deploy, true, initScript);
}

/** Get (or spawn) the shared dispatcher for this host. */
function ensureDispatcher(
  connection: Connection,
  cwd: string,
  deploy: DeployResult,
  initScript?: string,
  memorySinks?: {
    host?: (report: MemoryUsageReport) => void;
    hostStarted?: () => void;
    hostStopped?: () => void;
  },
): DispatcherConnection | null {
  const key = connectionScopeKey(connection);
  const existing = dispatchers.get(key);
  if (existing) {
    // Reopen within the grace window → cancel teardown, reuse the warm dispatcher.
    const hadGrace = !!existing.grace;
    if (existing.grace) { clearTimeout(existing.grace); existing.grace = undefined; }
    log.info('agent-remote', `dispatcher: reusing warm connection ${key}${hadGrace ? ' (cancelled idle-teardown grace)' : ''} — model cache stays warm`);
    return existing.conn;
  }
  log.info('agent-remote', `dispatcher: spawning new for ${key}`);
  const child = spawnDispatcherProc(connection, cwd, deploy, initScript);
  if (!child) return null;
  // The dispatcher writes ALL its logs to stderr as `[dispatcher] <level>: <msg>`.
  // Route each line to the matching main log level so a real dispatcher error
  // stands out instead of being buried under info noise (fail-loud). Unstructured
  // lines (e.g. a relayed exec crash trace with no prefix) stay as error.
  child.stderr?.on('data', (c: Buffer) => {
    for (const raw of c.toString().split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const m = /^\[dispatcher\]\s+(error|warn|info|debug):\s*(.*)$/.exec(line);
      if (m) log[m[1] as 'error' | 'warn' | 'info' | 'debug']('agent-remote', `dispatcher: ${m[2]}`);
      else log.error('agent-remote', `dispatcher stderr: ${line}`);
    }
  });
  child.on('error', (err) => log.error('agent-remote', `dispatcher proc error: ${err.message}`));
  const conn = createDispatcherConnection({
    proc: childToDispatcherProc(child),
    connectionType: connection.type,
    parseRemoteMessage,
    handleAppTool,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    onMemoryUsage: memorySinks?.host,
    onEmpty: () => {
      const e = dispatchers.get(key);
      if (!e || e.conn !== conn || e.grace) return;
      log.info('agent-remote', `dispatcher: last session closed for ${key} — arming ${DISPATCHER_GRACE_MS}ms idle-teardown grace`);
      e.grace = setTimeout(() => {
        if (dispatchers.get(key)?.conn === conn) {
          log.info('agent-remote', `dispatcher: grace expired for ${key} — tearing down`);
          memorySinks?.hostStopped?.();
          dispatchers.delete(key); conn.kill();
        }
      }, DISPATCHER_GRACE_MS);
      e.grace.unref?.();
    },
    // Dispatcher proc exited (crash / external kill). EVICT the dead conn from the
    // map — else the next ensureDispatcher "reuses" a corpse and openSession writes
    // to a closed stdin → caps init fails ("Failed to start agent-server") instead
    // of the intended "first reconnect re-spawns a fresh dispatcher".
    onDown: () => {
      const e = dispatchers.get(key);
      if (e?.conn !== conn) return; // a grace teardown / newer conn already replaced us
      if (e.grace) clearTimeout(e.grace);
      dispatchers.delete(key);
      log.warn('agent-remote', `dispatcher for ${key} exited — evicted; next connect spawns fresh`);
    },
  });
  dispatchers.set(key, { conn });
  memorySinks?.hostStarted?.();
  return conn;
}

export function wrapProcess(
  proc: ChildProcess,
  onTaskEvent?: (ev: TaskEvent) => void,
  onServerExecution?: (executionId: string, events: AsyncGenerator<AgentEvent>) => void,
  onHealth?: (health: ConnectionHealth) => void,
  onQueue?: (items: AgentQueueItem[]) => void,
  onSkillsReloaded?: (ok: boolean, error?: string) => void,
  onSessionEvent?: (event: AgentEvent) => void,
  projectId?: string,
  onMemoryUsage?: (report: MemoryUsageReport) => void,
  viewContext?: Pick<AppToolContext, 'agentViewId' | 'agentTabId' | 'consultationId' | 'provider'>,
  onDown?: () => void,
  downloadTarget?: AppToolContext['downloadTarget'],
): RemoteProcess {
  const dispatcher = createExecutionDispatcher(parseRemoteMessage, onTaskEvent, onServerExecution, onQueue, onSkillsReloaded, onSessionEvent);
  let buffer = '';
  let active = true;
  const agentSessionId = randomUUID();
  let downloadEpoch = 0;

  // ── Heartbeat: app→agent-server liveness + RTT (see §5.9 / connection-health.ts).
  // The `ping`/`pong` round-trip serves three things off one beat: the version-dir
  // lease (agent-server touches `.heartbeat` on ping), connection-health UX (RTT
  // measured client-side here), and zombie/dead detection. RTT is client-clock
  // only — pong echoes our `seq`, never the server's time.
  const health = new ConnectionHealthTracker(Date.now());
  // Start optimistic: the tracker's grace period reports 'healthy' until the
  // first beat could plausibly be missed. Seeding 'healthy' (not undefined)
  // suppresses a spurious init→healthy transition on the first beat — which
  // otherwise flushed a half-open window ("0/1 acked, no acks") because
  // emitHealth runs synchronously right after the ping is sent, before its pong
  // can round-trip.
  let lastHealthState: ConnectionHealthState = 'healthy';
  let established = false; // log the first successful ack once (startup confirmation)
  let heartbeatSeq = 0;

  // ACK logging — kept LEAN: a rolling in-memory window emits ONE summary line
  // at most once per HB_SUMMARY_MS of healthy beats (so a quiet 8–10h overnight
  // is a handful of lines, not per-beat), while any health-state change (slow /
  // unstable / dead / recovery — e.g. the dead→healthy blip after machine sleep)
  // is logged IMMEDIATELY and starts a fresh window so summaries never straddle
  // an anomaly. Time-driven (not beat-count) so it's robust to the beat interval.
  const HB_SUMMARY_MS = Number(process.env.SHELF_HEARTBEAT_SUMMARY_MS) || 3_600_000; // 60 min
  let win = { sent: 0, acked: 0, rttSum: 0, rttN: 0, rttMin: Infinity, rttMax: 0, since: Date.now() };
  const resetWin = (t: number) => { win = { sent: 0, acked: 0, rttSum: 0, rttN: 0, rttMin: Infinity, rttMax: 0, since: t }; };
  const flushWin = (t: number, tag: string) => {
    if (win.sent === 0) return;
    const rtt = win.rttN
      ? `rtt avg ${Math.round(win.rttSum / win.rttN)}ms (${win.rttMin}–${win.rttMax}ms)`
      : 'no acks';
    log.info('agent-remote', `heartbeat ${tag}: ${win.acked}/${win.sent} acked over ${Math.round((t - win.since) / 1000)}s, ${rtt}`);
    resetWin(t);
  };

  const emitHealth = () => {
    const now = Date.now();
    const h = health.evaluate(now);
    if (h.state !== lastHealthState) {
      flushWin(now, `pre-${h.state}`); // close the current window before the anomaly line
      log.info('agent-remote', `heartbeat health ${lastHealthState}→${h.state}`
        + (h.rttMs != null ? ` rtt=${h.rttMs}ms` : '')
        + (h.lastAckAgoMs != null ? ` lastAckAgo=${Math.round(h.lastAckAgoMs / 1000)}s` : ''));
      lastHealthState = h.state;
      onHealth?.(h);
    }
  };

  const heartbeatTimer = setInterval(() => {
    const now = Date.now();
    heartbeatSeq += 1;
    health.onSent(heartbeatSeq, now);
    win.sent += 1;
    try {
      proc.stdin?.write(JSON.stringify({ type: 'ping', seq: heartbeatSeq }) + '\n');
    } catch {
      /* stdin closed — the next evaluate() will surface unstable/dead */
    }
    emitHealth(); // catches missed-beat → unstable/dead between acks (flushes the window on change)
    if (now - win.since >= HB_SUMMARY_MS) flushWin(now, 'ok');
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.(); // never keep the process (or a test) alive for the beat

  proc.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    // A large residual means a wire frame is still mid-arrival (or, after a
    // sleep/network stall, that the stream desynced and no newline is closing
    // the frame). Debug-gated so it's silent unless a wedge repro executions it on.
    if (buffer.length > 16384) {
      log.debug('agent-remote', `stdout buffer residual len=${buffer.length} (frame mid-arrival or desync)`);
    }
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        log.info('agent-remote', `non-json line from agent-server, dropping: ${trimmed.slice(0, 100)}`);
        continue;
      }
      // Wire-RX trace (debug; off by default). Pairs with agent-server's wire-tx:
      // an event present in wire-tx but missing here = lost in transit (pipe /
      // sleep stall); present here but never rendered = dropped downstream
      // (dispatcher executionId / renderer). Exclude `log` (already routed below) and
      // `pong` (transport-level, handled below) to keep the signal on execution/content events.
      if (parsed?.type !== 'log' && parsed?.type !== 'pong') {
        const bit = (k: string, v: unknown) => (v == null ? '' : ` ${k}=${String(v).slice(0, 12)}`);
        log.debug('agent-remote', `wire-rx type=${parsed?.type}${bit('execution', parsed?.executionId)}${bit('msgType', parsed?.msgType)}${bit('msgId', parsed?.msgId)}`);
      }
      // Heartbeat ack — transport-level, never reaches the execution dispatcher.
      if (parsed?.type === 'pong') {
        const now = Date.now();
        if (typeof parsed.seq === 'number') {
          health.onAck(parsed.seq, now);
          win.acked += 1;
          const r = health.evaluate(now).rttMs;
          if (typeof r === 'number') {
            win.rttSum += r; win.rttN += 1;
            win.rttMin = Math.min(win.rttMin, r);
            win.rttMax = Math.max(win.rttMax, r);
          }
          if (!established) {
            established = true;
            log.info('agent-remote', `heartbeat established${typeof r === 'number' ? ` rtt=${r}ms` : ''}`);
          }
          // No per-beat pong trace: normal heartbeats are silent to keep the log
          // readable. Liveness after a wake is still visible via health-state
          // transitions + the periodic summary; a wedge (pongs stop) surfaces as
          // an unstable/dead health line.
        }
        emitHealth();
        continue;
      }
      if (parsed?.type === MEMORY_WIRE_TYPE.USAGE) {
        if (!active) {
          log.warn('agent-remote', 'late memory report from inactive direct exec — dropped');
          continue;
        }
        try {
          const report = parseMemoryUsageReport(parsed);
          if (onMemoryUsage) onMemoryUsage(report);
          else log.error('agent-remote', 'direct memory report has no registered sink — dropped');
        } catch (error) {
          log.error('agent-remote', `malformed direct memory report — dropped: ${String(error)}`);
        }
        continue;
      }
      // App-tool bridge — transport-level request/response (like pong), never a
      // execution event. An in-process bridge tool on the agent-server asks main to
      // act on a client-owned resource (skills-store); handle + reply by
      // requestId. See contracts/app-tool-bridge.
      // Diagnostic log from agent-server (it has no electron to write the file
      // itself). Route to @shared/logger at the carried level — main applies the
      // level filter. See src/agent-server/server-logger.ts.
      if (parsed?.type === 'log') {
        const raw = parsed.level;
        const level: 'error' | 'warn' | 'info' | 'debug' =
          raw === 'error' ? 'error' : raw === 'warn' ? 'warn' : raw === 'debug' ? 'debug' : 'info';
        const tag = typeof parsed.tag === 'string' ? parsed.tag : 'agent-server';
        log[level](tag, typeof parsed.msg === 'string' ? parsed.msg : String(parsed.msg));
        continue;
      }
      if (parsed?.type === 'app_tool') {
        const requestId = parsed.requestId;
        const op = typeof parsed.op === 'string' ? parsed.op : '';
        if (!active && op === SHELF_MCP.AUTHORIZE) {
          log.warn('agent-remote', 'authorization request from inactive exec rejected');
          continue;
        }
        const args = (parsed.args && typeof parsed.args === 'object') ? parsed.args : {};
        const auditStarted = typeof requestId === 'string'
          ? buildWorktreeAppToolAuditEvent({ requestId, op, args })
          : null;
        if (auditStarted) onSessionEvent?.(auditStarted);
        const epoch = downloadEpoch;
        const resultPromise = !active && (isDelegationOperation(op) || isNotesTrashOperation(op) || op === M.OP || Object.values(BOARD_OP).some(value => value === op))
          ? Promise.resolve({ ok: false, error: 'Inactive Agent channel' })
          : handleAppTool(op, args, { projectId, agentSessionId, ...viewContext,
            ...(op === WEB_DOWNLOAD.op ? { downloadTarget, isActive: () => active && epoch === downloadEpoch } : {}),
            ...(isConsultationOperation(op) || isNotesOperation(op) || isNotesTrashOperation(op) || op === M.OP || isTaskOperation(op) || op === D.OP.SEND || op === D.OP.RESULT || op === BOARD_OP.POST ? { isActive: () => active } : {}) });
        void resultPromise.then((result) => {
          if (typeof requestId === 'string') {
            const auditCompleted = buildWorktreeAppToolAuditEvent({ requestId, op, args, result });
            if (auditCompleted) onSessionEvent?.(auditCompleted);
          }
          try {
            proc.stdin?.write(JSON.stringify({ type: 'app_tool_result', requestId, ...result }) + '\n');
          } catch { /* stdin closed — bridge tool will time out / get a dead channel */ }
        });
        continue;
      }
      if (!active && parsed?.type === SHELF_MCP.STATUS) {
        log.debug('agent-remote', 'late Shelf MCP status from inactive exec — dropped');
        continue;
      }
      dispatcher.feed(parsed);
    }
  });

  proc.stderr?.on('data', (chunk: Buffer) => {
    log.error('agent-remote', 'stderr:', chunk.toString());
  });

  let wrapped: RemoteProcess;

  proc.on('exit', (code, signal) => {
    if (active) {
      onDown?.();
      if (viewContext?.consultationId) dispatcher.failAllExecutions('Consultation process exited');
    }
    active = false;
    directProcesses.delete(wrapped);
    // Transport is gone. Nothing auto-recovers this — the session stays wedged
    // (sends write to a dead stdin, no events flow) until the user manually
    // disconnect→connect (respawn). Warn (not info) so it surfaces at the
    // default log level: an unexpected exit here is the likely culprit behind
    // "agent stuck after sleep". See connection-wedge trace.
    log.warn('agent-remote', `agent-server process exited code=${code} signal=${signal} — transport down until reconnect`);
  });

  // spawn() 對 ENOENT 等失敗是非同步 emit 'error' event，try/catch 抓不到；
  // 沒掛 listener 會升級成 uncaught exception 把 main process 撞掉。
  // 觸發時 flush trace buffer，把 shell-env / spawn 的 PATH 等診斷資訊倒進 log。
  proc.on('error', (err) => {
    log.error('agent-remote', `Process error: ${err.message}`);
    log.flushTrace('agent-remote', `proc error: ${err.message}`);
  });

  wrapped = {
    sendLine: (msg) => {
      if ((msg as { type?: string }).type === 'stop') downloadEpoch++;
      const w = proc.stdin;
      // Fail-loud on a write to a dead pipe: after a sleep/crash the stdin can be
      // ended/destroyed while the session still thinks it's live, so the send is
      // silently swallowed (a prime "Continue does nothing" suspect). Still write
      // (no behavior change) — but WARN so the drop is visible; else debug-trace
      // the normal send. See connection-wedge trace.
      if (!w || w.writableEnded || w.destroyed) {
        log.warn('agent-remote', `sendLine to non-writable stdin (ended=${w?.writableEnded} destroyed=${w?.destroyed}) type=${(msg as any)?.type}`);
      } else {
        log.debug('agent-remote', `wire-tx-stdin type=${(msg as any)?.type}`);
      }
      w?.write(JSON.stringify(msg) + '\n');
    },
    registerExecution: dispatcher.registerExecution,
    registerSkillValidation: dispatcher.registerSkillValidation,
    awaitReady: dispatcher.awaitReady,
    onResponse: dispatcher.onResponse,
    kill: () => {
      // Ending stdin triggers agent-server's normal-closure path (rl.on('close') →
      // reap escaped detached tasks → dispose → exit). Because that reap is ASYNC,
      // give it a grace window to self-exit before force-killing — an immediate
      // proc.kill() (SIGTERM) would cut the reap off. unref'd so it can't delay
      // app-quit; the CLI self-exits on its own stdin-EOF regardless.
      clearInterval(heartbeatTimer);
      active = false;
      directProcesses.delete(wrapped);
      if (viewContext?.consultationId) dispatcher.failAllExecutions('Consultation session closed');
      proc.stdin?.end();
      const forceKill = setTimeout(() => { try { proc.kill(); } catch { /* already exited */ } }, SHUTDOWN_GRACE_MS);
      forceKill.unref();
      proc.once('exit', () => clearTimeout(forceKill));
    },
  };
  directProcesses.add(wrapped);
  return wrapped;
}

function parseQuotaSegment(value: unknown): StatusSegment | undefined {
  if (!value || typeof value !== 'object' || !('text' in value) || typeof value.text !== 'string') return;
  const segment: StatusSegment = { text: value.text };
  if ('severity' in value) {
    const { severity } = value;
    if (severity === 'normal' || severity === 'info' || severity === 'warning' || severity === 'critical') {
      segment.severity = severity;
    }
  }
  if ('quotaDescription' in value && typeof value.quotaDescription === 'string') {
    segment.quotaDescription = value.quotaDescription;
  }
  if ('resetAt' in value && isQuotaResetAt(value.resetAt)) segment.resetAt = value.resetAt;
  return segment;
}

export function parseRemoteMessage(msg: any): AgentEvent | null {
  if (msg.type === CC.RECONCILED) {
    if (!validConfigControl(msg.request)) return null;
    const { requestId, key, value } = msg.request;
    return { type: CC.RECONCILED, update: { requestId, key, value, state: CC.STATE.CONFIRMED, reconciled: true } };
  }
  if (msg.type === SHELF_MCP.STATUS) {
    try { return { type: SHELF_MCP.STATUS, status: parseShelfMcpStatus(msg.status) }; }
    catch { log.error('agent-remote', 'Invalid Shelf MCP startup status — dropped'); return null; }
  }
  if (msg.type === 'message') {
    // Construct discriminated union by msgType — each variant only exposes the
    // fields it actually needs. Provider is responsible for sending matching
    // shape; unknown msgType returns null (caller drops the message).
    const payload = buildAgentMessagePayload(msg);
    if (!payload) return null;
    return { type: 'message', payload };
  }

  if (msg.type === 'plan') {
    return { type: 'plan', content: typeof msg.content === 'string' ? msg.content : '' };
  }

  if (msg.type === 'capabilities') {
    // Mid-execution capabilities (e.g. /model slash, provider model promotion).
    // Mirror the field extraction used by getCapabilities()'s RPC response so
    // the renderer's setCapabilities gets the same shape.
    return {
      type: 'capabilities',
      caps: {
        models: msg.models ?? [],
        permissionModes: msg.permissionModes ?? [],
        permissionControl: msg.permissionControl ?? SHELF_PERMISSION_CONTROL,
        effortLevels: msg.effortLevels ?? [],
        slashCommands: msg.slashCommands ?? [],
        appSkillCommands: msg.appSkillCommands?.available === true ? { available: true } : undefined,
        authMethod: msg.authMethod,
        currentModel: msg.currentModel,
        confirmedPrefs: msg.confirmedPrefs,
        defaultedPrefs: msg.defaultedPrefs,
        currentEffort: msg.currentEffort,
        currentPermissionMode: msg.currentPermissionMode,
        authRequired: msg.authRequired,
      },
    };
  }

  if (msg.type === 'status') {
    return {
      type: 'status',
      ...(msg[METRICS_EXECUTION_ABORTED] === true ? { executionAborted: true } : {}),
      ...(typeof msg[PRE_DISPATCH_FAILURE] === 'string' ? { preDispatchFailure: msg[PRE_DISPATCH_FAILURE] } : {}),
      payload: {
        state: msg.state,
        model: msg.model,
        costUsd: msg.costUsd,
        inputTokens: msg.inputTokens,
        outputTokens: msg.outputTokens,
        numTurns: msg.numTurns,
        sessionId: msg.sessionId,
        contextUsage: msg.contextUsage,
        runningDetail: msg.runningDetail,
        rateLimits: Array.isArray(msg.rateLimits)
          ? msg.rateLimits.map(parseQuotaSegment).filter((segment: StatusSegment | undefined) => segment !== undefined)
          : undefined,
        credits: msg.credits === null ? null : parseQuotaSegment(msg.credits),
      },
    };
  }

  if (msg.type === 'stream') {
    const streamDiagnostic = parseAgentStreamDiagnostic(msg.streamDiagnostic);
    return {
      type: 'stream',
      payload: {
        msgId: msg.msgId ?? `legacy-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        type: msg.streamType ?? 'text',
        content: msg.content ?? '',
        ...(streamDiagnostic ? { streamDiagnostic } : {}),
      },
    };
  }

  if (msg.type === 'auth_required') {
    return { type: 'auth_required', provider: msg.provider ?? COPILOT_PROVIDER };
  }

  if (msg.type === 'auth_login_prompt') {
    if (typeof msg.verificationUri !== 'string' || typeof msg.userCode !== 'string') return null;
    return {
      type: 'auth_login_prompt',
      provider: msg.provider ?? COPILOT_PROVIDER,
      verificationUri: msg.verificationUri,
      userCode: msg.userCode,
      prefilledUri: typeof msg.prefilledUri === 'string' ? msg.prefilledUri : msg.verificationUri,
      ...(typeof msg.manualAttemptId === 'string' ? { manualAttemptId: msg.manualAttemptId } : {}),
    };
  }

  if (msg.type === 'auth_login_done') {
    return {
      type: 'auth_login_done',
      provider: msg.provider ?? COPILOT_PROVIDER,
      ok: !!msg.ok,
      cancelled: msg.cancelled === true ? true : undefined,
      error: typeof msg.error === 'string' ? msg.error : undefined,
    };
  }

  if (msg.type === 'picker_request') {
    if (typeof msg.id !== 'string' || !Array.isArray(msg.prompts)) {
      return null;
    }
    // Defensive validation — each prompt must have a question + options array.
    // Skip the whole message on malformed payload rather than render half a UI.
    const prompts = msg.prompts.map((p: any) => {
      if (!p || typeof p.question !== 'string' || !Array.isArray(p.options)) return null;
      return {
        question: p.question,
        header: typeof p.header === 'string' ? p.header : undefined,
        multiSelect: !!p.multiSelect,
        options: p.options.map((o: any) => ({
          label: typeof o?.label === 'string' ? o.label : '',
          description: typeof o?.description === 'string' ? o.description : undefined,
          preview: typeof o?.preview === 'string' ? o.preview : undefined,
        })),
        inputType: p.inputType === 'text' || p.inputType === 'number' || p.inputType === 'integer'
          ? p.inputType
          : undefined,
        currentValue: Array.isArray(p.currentValue) || typeof p.currentValue === 'string'
          ? p.currentValue
          : undefined,
      };
    });
    if (prompts.some((p: unknown) => p === null)) return null;
    return {
      type: 'picker_request',
      id: msg.id,
      prompts: prompts as Array<NonNullable<typeof prompts[number]>>,
    };
  }

  if (msg.type === 'error') {
    // Log to file for postmortem — these errors are otherwise only surfaced
    // to the renderer via IPC and disappear when the session ends.
    log.error('agent-remote', 'remote error:', msg.error ?? 'Unknown remote error');
    return { type: 'error', error: msg.error ?? 'Unknown remote error' };
  }

  return null;
}

/**
 * Build a canonical `AgentMessage` from the raw wire payload's msgType.
 * Returns null for unknown / unsupported msgType so callers can drop them
 * cleanly instead of forwarding ill-shaped payloads to the renderer.
 */
function buildAgentMessagePayload(msg: any): import('./types').AgentMessage | null {
  const t = msg.msgType;
  // msgId is the universal upsert key (provider-minted).
  const msgId: string = msg.msgId ?? `legacy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // Subagent nesting link (reply + fold_*). Passed through so the renderer can
  // nest the message under its outer Agent card. See subagent-display.
  const parent = typeof msg.parentToolUseId === 'string' ? { parentToolUseId: msg.parentToolUseId } : {};
  switch (t) {
    case 'reply':
    case 'note':
    case 'system':
    case 'error':
      return { msgId, type: t, content: msg.content ?? '', ...parent };
    case 'fold_text': {
      if (typeof msg.label !== 'string') return null;
      return {
        msgId,
        type: 'fold_text',
        label: msg.label,
        ...(typeof msg.subtitle === 'string' ? { subtitle: msg.subtitle } : {}),
        ...(typeof msg.errorMessage === 'string' ? { errorMessage: msg.errorMessage } : {}),
        ...(msg.body && typeof msg.body.content === 'string'
          ? { body: { content: msg.body.content, ...(msg.body.tone === 'muted' ? { tone: 'muted' as const } : {}) } }
          : {}),
        ...parent,
      };
    }
    case 'fold_code': {
      if (typeof msg.label !== 'string') return null;
      const checked = readAgentExecution(msg.execution);
      if (checked.anomaly) log.warn('agent-execution', checked.anomaly, { msgId });
      return {
        msgId,
        type: 'fold_code',
        ...(typeof msg.details === 'string' ? { details: msg.details } : {}),
        ...(checked.execution ? { execution: checked.execution } : {}),
        label: msg.label,
        ...(typeof msg.subtitle === 'string' ? { subtitle: msg.subtitle } : {}),
        ...(typeof msg.errorMessage === 'string' ? { errorMessage: msg.errorMessage } : {}),
        ...(msg.body && typeof msg.body.content === 'string' ? { body: { content: msg.body.content } } : {}),
        ...parent,
      };
    }
    case 'fold_markdown': {
      if (typeof msg.label !== 'string') return null;
      return {
        msgId,
        type: 'fold_markdown',
        label: msg.label,
        ...(typeof msg.subtitle === 'string' ? { subtitle: msg.subtitle } : {}),
        ...(typeof msg.errorMessage === 'string' ? { errorMessage: msg.errorMessage } : {}),
        ...(msg.body && typeof msg.body.content === 'string' ? { body: { content: msg.body.content } } : {}),
        ...parent,
      };
    }
    case 'fold_diff': {
      if (typeof msg.label !== 'string') return null;
      const checked = msg.body === undefined ? undefined : readAgentDiff(msg.body?.diff);
      if (checked && !checked.ok) log.warn('agent-diff', 'Invalid diff body', { msgId, reason: checked.reason });
      return {
        msgId,
        type: 'fold_diff',
        label: msg.label,
        ...(typeof msg.subtitle === 'string' ? { subtitle: msg.subtitle } : {}),
        ...(typeof msg.errorMessage === 'string' ? { errorMessage: msg.errorMessage } : {}),
        ...parent,
        ...(checked?.ok ? { body: { diff: checked.diff } } : {}),
        ...(checked && !checked.ok ? { errorMessage: [msg.errorMessage, AGENT_DIFF_ERROR].filter(Boolean).join('; ') } : {}),
      };
    }
    default:
      return null;
  }
}
