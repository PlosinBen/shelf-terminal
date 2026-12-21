import { ownConversationRestore } from '../conversation-restore';
import { CONSULTANT_ROLE, type AgentSessionRole } from '@shared/agent-consultation';
import { consultantPlanMode, decideConsultantPermission } from '../acp/consultant';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { stopProcess } from '../stop-process';
import { methods, RequestError, type AgentApp, type Stream, type InitializeResponse, type StopReason } from '@agentclientprotocol/sdk/unstable';
import type { AgentPrefs } from '@shared/types';
import { AgentInitializationError, savedPrefRecovery } from '@shared/agent-init-recovery';
import { CONFIG_EDIT_KEYS, type ConfigEditKey } from '@shared/config-ack';
import { ConfigControlRejectedError } from '@shared/agent-config-control';
import { ANTIGRAVITY, acceptsAntigravityPromptSource } from '@shared/antigravity';
import { validAntigravityLoginCode } from '@shared/antigravity-login-code';
import { modelInputPrompt } from '../../input-prompt';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import { applyEnvMap, type EnvMap } from '@shared/project-env';
import { PERMISSION_CONTROL_STRATEGIES } from '@shared/permission-controls';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import type { ShelfMcpEndpoint } from '@shared/shelf-mcp';
import type { ModelCacheClient, ProviderCapabilities, ServerBackend, SendFn, SkillsReloadOutcome } from '../types';
import { ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE, unavailableWorktreePrefs, worktreePrefOptions } from '@shared/worktree-agent-prefs';
import { openAcpConnection, spawnAgentStdio, type AcpConnection, type PermissionHandler } from '../acp/connection';
import { createSessionDriver, type AcpSession, type StartSessionOptions } from '../acp/client';
import { projectUpdateSteps } from './plan';
import { createPermissionBridge } from '../acp/permission';
import { toAcpMcpServers } from '../acp/mcp';
import { loadProjectedMcpServers, withoutBuiltinShelfMcp } from '../mcp-config';
import { serverLog } from '../../server-logger';
import { AGENT_INPUT_SOURCE } from '@shared/agent-input';
import { mapSessionCapabilitiesWithCurrent, configOptionIdForCategory, type AcpSessionCapabilitiesInput } from '../acp/capabilities';
import { antigravityRoot, antigravityArgs, antigravityEnv, resolveAntigravityBinary, writeAntigravitySkillsManifest } from './runtime';
import { createAntigravityQuotaRefresh } from './account-quota';
import type { ManualLogin, ManualLoginOptions } from './manual-login';

interface Dependencies {
  /** Protocol fixture only; production always uses the verified official binary. */
  openAgent?: () => { target: AgentApp | Stream; child?: ChildProcess };
  root?: (appId: string) => string;
  timeoutMs?: number;
  getShelfMcp?: (role?: AgentSessionRole) => Promise<ShelfMcpEndpoint | null>;
  projectEnv?: EnvMap;
  readUsage?: (appId: string) => Promise<string>;
  openManualLogin?: (options: ManualLoginOptions) => ManualLogin;
}

const authMethod = {
  kind: 'oauth',
  instructions: [{ label: 'Antigravity requires local macOS on Apple Silicon or Intel. Use your personal Google account. The official CLI may reuse its saved sign-in or open your browser. Confirm the account and plan before sending a prompt.' }],
};
const AUTO_MODE = 'auto';
const CLEAR_COMMAND = { name: 'clear', description: 'Start a fresh conversation and keep this View’s history' };
const PERMISSION_LOG_EVENT = 'permission_decision';
const LOGGED_MODES = new Set(['auto', 'default', 'ask', 'accept-edits', 'plan', 'execute']);
const LOGGED_TOOL_KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']);
const LOGGED_TOOLS = new Set(['call_mcp_tool', 'run_command', 'read_file', 'write_file', 'edit_file']);

function fieldType(value: unknown): string {
  if (value === undefined) return 'absent';
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function logPermissionDecision(tool: Parameters<PermissionHandler>[0]['params']['toolCall'],
  mode: string | undefined, decision: 'auto_allow' | 'ui' | 'cancelled',
  reason: 'auto_mode' | 'non_auto_mode' | 'no_allow_once' | 'inactive_connection' | 'inactive_session' | 'inactive_turn') {
  const input = tool.rawInput && typeof tool.rawInput === 'object' && !Array.isArray(tool.rawInput)
    ? tool.rawInput as Record<string, unknown> : undefined;
  serverLog('info', ANTIGRAVITY_PROVIDER, PERMISSION_LOG_EVENT, {
    decision, reason,
    mode: mode === undefined ? 'absent' : LOGGED_MODES.has(mode) ? mode : 'other',
    kind: tool.kind == null ? 'absent' : LOGGED_TOOL_KINDS.has(tool.kind) ? tool.kind : 'unknown',
    tool: typeof tool.name !== 'string' ? fieldType(tool.name)
      : LOGGED_TOOLS.has(tool.name) ? tool.name : tool.name.startsWith('mcp_') ? 'mcp_name_shape' : 'other',
    fields: {
      rawInput: fieldType(tool.rawInput), rawOutput: fieldType(tool.rawOutput), metadata: fieldType(tool._meta),
      commandLine: fieldType(input?.CommandLine), bypassSandbox: fieldType(input?.BypassSandbox),
      serverName: fieldType(input?.ServerName), toolName: fieldType(input?.ToolName), arguments: fieldType(input?.Arguments),
    },
  });
}

/** Interactive personal OAuth adapter. Credentials remain owned by the CLI. */
export function createAntigravityBackend(deps: Dependencies = {}): ServerBackend {
  let conn: AcpConnection | undefined;
  let child: ChildProcess | undefined;
  let initialized: InitializeResponse | undefined;
  let opening: Promise<AcpConnection> | undefined;
  let reusingSignIn: Promise<void> | undefined;
  let preparingSession: Promise<AcpSession> | undefined;
  let root: string | undefined;
  let appIdentity: string | undefined;
  let authenticated = false;
  let modelCache: ModelCacheClient | undefined;
  let preferenceCacheScope: string | undefined;
  let loginPending = false;
  let loginGeneration = 0;
  let manualAttempt: { abort: AbortController; id: string; submit?: ManualLogin['submit']; task?: Promise<void> } | undefined;
  let savedRestoreId: string | null | undefined;
  let postManualLoginConnection: AcpConnection | undefined;
  let session: AcpSession | undefined;
  let sessionOptions: StartSessionOptions | undefined;
  let refreshingSkills: Promise<SkillsReloadOutcome> | undefined;
  let onRefreshedCommands: (() => void) | undefined;
  let sessionPrefsConfirmed = false;
  let sessionState: AcpSessionCapabilitiesInput = {};
  let sessionSend: SendFn | undefined;
  let intent: AgentPrefs = {};
  let isConsultant = false;
  let requiredWorkerMode: typeof AUTO_MODE | undefined;
  let epoch = 0;
  let sessionEpoch = 0;
  let lastSessionId: string | undefined;
  let ignoreRestoreContext = false;
  let activeTurn: { cwd: string; stopping: boolean; completion?: Promise<StopReason>; permissionSend?: SendFn } | undefined;
  let stoppedSession: { cwd: string; id: string } | undefined;
  let configuredConversation: typeof stoppedSession;
  let configurationReadback: { key: ConfigEditKey; reconcile: () => void } | undefined;
  let modeConfirmation: { target: string; resolve: () => void; reject: (error: Error) => void } | undefined;
  const permission = createPermissionBridge(() => activeTurn?.permissionSend ?? null);
  function handlePermission(current: AcpConnection, request: Parameters<PermissionHandler>[0]): ReturnType<PermissionHandler> {
    const { sessionId, toolCall, options } = request.params;
    const mode = sessionState.modes?.currentModeId;
    const stale = conn !== current || current.signal.aborted ? 'inactive_connection'
      : session?.sessionId !== sessionId ? 'inactive_session'
      : !activeTurn?.permissionSend || activeTurn.stopping ? 'inactive_turn' : undefined;
    if (stale) {
      logPermissionDecision(toolCall, mode, 'cancelled', stale);
      return { outcome: { outcome: 'cancelled' } };
    }
    if (isConsultant) return decideConsultantPermission(request.params);
    const once = options.find(option => option.kind === 'allow_once');
    if (mode === AUTO_MODE && once) {
      logPermissionDecision(toolCall, mode, 'auto_allow', 'auto_mode');
      return { outcome: { outcome: 'selected', optionId: once.optionId } };
    }
    logPermissionDecision(toolCall, mode, 'ui', mode === AUTO_MODE ? 'no_allow_once' : 'non_auto_mode');
    return permission.onRequestPermission(request);
  }
  const createDriver = (current?: AcpConnection) => createSessionDriver({ traceStreams: true, projectToolPlan: projectUpdateSteps, onStateChange: (id, change) => {
    if (conn !== current || current?.signal.aborted || session?.sessionId !== id) return;
    if (change.kind === 'config_options') sessionState.configOptions = change.configOptions;
    else if (sessionState.modes) {
      sessionState.modes = { ...sessionState.modes, currentModeId: change.currentModeId };
      if (modeConfirmation) {
        if (change.currentModeId === modeConfirmation.target) modeConfirmation.resolve();
        else modeConfirmation.reject(new Error('Antigravity did not confirm the requested native mode'));
      }
    }
    if (activeTurn?.completion && !activeTurn.stopping) {
      const caps = capabilities(true);
      // Native commands may change settings during a manual turn. Preserve the
      // same authoritative values that the renderer persists, not older intent.
      captureSessionPreferences(caps);
      sessionSend?.({ type: 'capabilities', ...caps });
    }
  } });
  let driver = createDriver();
  function capabilities(publish = false): ProviderCapabilities {
    const nativeCommands = session ? driver.getAvailableCommands(session.sessionId) ?? [] : [];
    const caps = mapSessionCapabilitiesWithCurrent({ ...sessionState,
      availableCommands: [...nativeCommands.filter(command => command.name !== CLEAR_COMMAND.name), CLEAR_COMMAND] });
    if (publish && modelCache && authenticated && sessionPrefsConfirmed && !conn?.signal.aborted && session) {
      // ACP provides no stable account ID. A live authenticated session is the
      // scope we can verify without reauthenticating or reading credentials.
      preferenceCacheScope ??= `worktree:${randomUUID()}`;
      modelCache.put(preferenceCacheScope, ANTIGRAVITY_PROVIDER, caps.models);
      if (caps.currentModel && caps.models.some(model => model.value === caps.currentModel)) {
        modelCache.put(JSON.stringify([preferenceCacheScope, caps.currentModel]), ANTIGRAVITY_PROVIDER, caps.effortLevels);
      }
    }
    return { ...caps, permissionModes: [], authMethod: deps.openManualLogin
      ? { ...authMethod, instructions: [{ label: 'Use your personal Google account. Copy the sign-in URL into your chosen browser profile and paste the authorization code back into Shelf.' }] }
      : authMethod, authRequired: !authenticated,
      permissionControl: { strategy: PERMISSION_CONTROL_STRATEGIES.NATIVE,
        ...(sessionState.modes ? { mode: { label: 'Mode', currentValue: sessionState.modes.currentModeId,
          options: sessionState.modes.availableModes.map(m => ({
            value: m.id, displayName: m.name,
            ...(m.id === AUTO_MODE ? { severity: 'critical' as const } : {}),
          })) } } : {}) } };
  }
  function captureSessionPreferences(caps: ProviderCapabilities) {
    intent = { ...intent,
      ...(caps.currentModel !== undefined ? { model: caps.currentModel } : {}),
      ...(caps.currentEffort !== undefined ? { effort: caps.currentEffort } : {}),
      ...(sessionState.modes ? { nativeMode: sessionState.modes.currentModeId } : {}),
    };
  }
  function assertCurrent(current: AcpConnection) {
    if (conn !== current || current.signal.aborted) throw new Error('Antigravity connection changed during operation');
  }
  function close(expected?: AcpConnection, terminate = true) {
    if (expected && conn !== expected) return;
    epoch++; opening = undefined;
    reusingSignIn = undefined;
    preparingSession = undefined;
    modeConfirmation?.reject(new Error('Antigravity connection closed during mode confirmation')); modeConfirmation = undefined;
    authenticated = false;
    postManualLoginConnection = undefined;
    permission.cancelAll();
    forgetSession();
    initialized = undefined;
    const old = conn; conn = undefined;
    const oldChild = child; child = undefined;
    old?.close();
    if (terminate) {
      try { oldChild?.kill(); } catch { /* Best-effort outside stop. */ }
    }
  }
  async function bounded<T>(promise: Promise<T>, label: string, current: AcpConnection, ms = deps.timeoutMs ?? 30_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([promise, new Promise<never>((_, reject) => {
        timer = setTimeout(() => { close(current); reject(new Error(`Antigravity ${label} timed out`)); }, ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function connect(cwd: string, appId?: string): Promise<AcpConnection> {
    if (!appId) throw new Error('Antigravity requires a Shelf app identity');
    if (appIdentity && appIdentity !== appId) throw new Error('Antigravity app identity cannot change on an existing backend');
    // signal abort is synchronous; the closed-promise cleanup runs later.
    // Retire stale session/auth state before replacing the connection pointer.
    if (conn?.signal.aborted) close(conn);
    if (opening) return opening;
    if (conn && !conn.signal.aborted) return conn;
    let owned: AcpConnection | undefined;
    const pending = (async () => {
      appIdentity = appId;
      root = (deps.root ?? antigravityRoot)(appId);
      fs.mkdirSync(root, { recursive: true });
      // Only Shelf-owned state; never alter global CLI configuration or keyring.
      const profile = path.join(root, 'gemini', 'shelf');
      fs.mkdirSync(profile, { recursive: true });
      const settings = path.join(profile, 'settings.json');
      if (!fs.existsSync(settings)) fs.writeFileSync(settings, JSON.stringify({ auth: { type: ANTIGRAVITY.authMethod } }), { mode: 0o600, flag: 'wx' });
      let configured;
      try { configured = JSON.parse(fs.readFileSync(settings, 'utf8')); }
      catch { throw new Error('Antigravity Shelf profile settings are invalid'); }
      if (configured.auth?.type !== ANTIGRAVITY.authMethod || configured.modelProvider || configured.gcp) {
        throw new Error('Antigravity profile must use personal Google OAuth only. Restore the Shelf profile settings before reconnecting.');
      }
      writeAntigravitySkillsManifest(root, appId);
      const opened = deps.openAgent?.() ?? (() => {
        const spawned = spawnAgentStdio(resolveAntigravityBinary(root!), antigravityArgs(root!), {
          cwd, env: antigravityEnv(process.env, deps.projectEnv),
        });
        return { target: spawned.stream, child: spawned.child };
      })();
      child = opened.child;
      const current = openAcpConnection(opened.target, { name: 'shelf',
        onRequestPermission: request => handlePermission(current, request),
        onSessionUpdate: notification => {
          if (conn !== current || current.signal.aborted) return;
          activeDriver.onSessionUpdate(notification);
          if (notification.update.sessionUpdate === 'available_commands_update' && session?.sessionId === notification.sessionId) {
            onRefreshedCommands?.();
            if (!refreshingSkills && !preparingSession && !modeConfirmation) {
              sessionSend?.({ type: 'capabilities', ...capabilities(), confirmedPrefs: {} });
            }
          }
        } });
      const activeDriver = createDriver(current); driver = activeDriver; owned = current;
      conn = current;
      child?.once('error', error => current.close(error));
      child?.once('exit', () => current.close());
      const response = await bounded(current.initialized, 'initialize', current);
      assertCurrent(current);
      if (!response.authMethods?.some(method => method.id === ANTIGRAVITY.authMethod)) throw new Error('Antigravity does not offer personal Google OAuth');
      initialized = response;
      void current.closed.then(() => { if (conn === current) close(); });
      return current;
    })().catch(error => { if (owned) close(owned); throw error; }).finally(() => { if (opening === pending) opening = undefined; });
    opening = pending;
    return pending;
  }
  async function authenticate(current: AcpConnection, timeoutMs = deps.timeoutMs ?? 180_000, login = loginGeneration) {
    assertCurrent(current);
    if (login !== loginGeneration) throw new Error('Antigravity sign-in was cancelled');
    await bounded(current.agent.request(methods.agent.authenticate, { methodId: ANTIGRAVITY.authMethod }), 'personal sign-in', current, timeoutMs);
    assertCurrent(current);
    if (login !== loginGeneration) throw new Error('Antigravity sign-in was cancelled');
    authenticated = true;
  }
  async function reusePersonalChoice(current: AcpConnection, cwd: string, restoreId?: string | null) {
    if (authenticated || loginPending || !root) return;
    if (reusingSignIn) return reusingSignIn;
    const marker = path.join(root, 'personal-sign-in.json');
    if (!fs.existsSync(marker)) return;
    let selected;
    try { selected = JSON.parse(fs.readFileSync(marker, 'utf8')); }
    catch { throw new Error('Antigravity saved sign-in choice is invalid'); }
    // Capability RPC has a 30s deadline. An expired saved login returns to the
    // explicit login pane rather than leaving a browser flow running behind it.
    if (selected.method !== ANTIGRAVITY.authMethod) return;
    const pending = (deps.openManualLogin
      ? prepareSession(current, cwd, restoreId).then(() => {})
      : authenticate(current, deps.timeoutMs ?? 25_000))
      .finally(() => { if (reusingSignIn === pending) reusingSignIn = undefined; });
    reusingSignIn = pending;
    return pending;
  }
  function prepareSession(current: AcpConnection, cwd: string, restoreId?: string | null, configPrefs?: AgentPrefs): Promise<AcpSession> {
    assertCurrent(current);
    if (preparingSession) return preparingSession;
    const pending = (async () => {
      if (!session) {
        const activeDriver = driver;
        const revision = sessionEpoch;
        const resumeId = lastSessionId ??= ignoreRestoreContext ? undefined : restoreId ?? undefined;
        const supportsHttp = initialized?.agentCapabilities?.mcpCapabilities?.http === true;
        const endpoint = supportsHttp && deps.getShelfMcp
          ? await bounded(deps.getShelfMcp(isConsultant ? CONSULTANT_ROLE : undefined), 'Shelf MCP setup', current)
          : undefined;
        assertCurrent(current);
        const warn = (message: string) => serverLog('warn', ANTIGRAVITY_PROVIDER, `MCP config: ${message}`);
        const projected = isConsultant ? { servers: {}, errors: [] }
          : loadProjectedMcpServers(appIdentity, applyEnvMap(process.env, deps.projectEnv ?? {}));
        projected.errors.forEach(warn);
        const custom = withoutBuiltinShelfMcp(projected.servers, warn);
        for (const [name, server] of Object.entries(custom)) {
          if (server.type === 'http' && !supportsHttp) {
            warn(`Skipping MCP server "${name}": Antigravity did not advertise HTTP MCP support`);
            delete custom[name];
          }
        }
        const options = { cwd, mcpServers: toAcpMcpServers({
          ...custom,
          ...(endpoint && {
            [SHELF_MCP_SERVER_NAME]: { type: 'http', url: endpoint.url, headers: { ...endpoint.headers } },
          }),
        }) };
        let next: AcpSession;
        if (resumeId) {
          if (initialized?.agentCapabilities?.sessionCapabilities?.resume) next = await bounded(activeDriver.resume(current.agent, resumeId, options), 'session restore', current);
          else if (initialized?.agentCapabilities?.loadSession) next = await bounded(activeDriver.load(current.agent, resumeId, options), 'session restore', current);
          else throw new Error('Antigravity cannot restore this conversation');
        } else next = await bounded(activeDriver.startNew(current.agent, options), 'session creation', current)
          .catch(error => { throw new Error(`Antigravity could not create an ACP session: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); });
        assertCurrent(current);
        if (revision !== sessionEpoch) { activeDriver.forget(next.sessionId); throw new Error('Antigravity session changed during creation'); }
        if (resumeId && next.sessionId !== resumeId) {
          activeDriver.forget(next.sessionId);
          throw new Error('Antigravity returned a different conversation during restore');
        }
        // The manual flow verifies the CLI-owned credentials by opening the
        // actual ACP session. ACP authenticate can initiate another OAuth.
        if (deps.openManualLogin) authenticated = true;
        session = next;
        sessionOptions = options;
        sessionState = session.newSessionResponse ?? session.resumeSessionResponse ?? session.loadSessionResponse ?? {};
        if (!ignoreRestoreContext) publishSessionId(next);
      }
      return session;
    })().catch(error => {
      if (configPrefs) throw new ConfigControlRejectedError(`Could not restore the Antigravity conversation: ${(error as Error).message}`);
      throw error;
    }).then(async active => {
      const prefs = { ...(configPrefs ?? intent) };
      if (configurationReadback) delete prefs[configurationReadback.key];
      await reconcilePreferences(current, active, prefs, configPrefs !== undefined);
      assertSession(current, active);
      sessionPrefsConfirmed = true;
      if (!lastSessionId) publishSessionId(active);
      if (!configurationReadback) stoppedSession = undefined;
      return active;
    }).finally(() => { if (preparingSession === pending) preparingSession = undefined; });
    preparingSession = pending;
    return pending;
  }
  function publishSessionId(active: AcpSession) {
    lastSessionId = active.sessionId;
    sessionSend?.({ type: 'context_patch', patch: { lastSdkSessionId: active.sessionId } });
  }
  function forgetSession() {
    sessionEpoch++;
    if (session) driver.forget(session.sessionId);
    session = undefined;
    sessionOptions = undefined;
    sessionState = {};
    sessionPrefsConfirmed = false;
    preferenceCacheScope = undefined;
  }
  function assertSession(current: AcpConnection, active: AcpSession) {
    assertCurrent(current);
    if (session !== active) throw new Error('Antigravity session changed during configuration');
  }
  async function refreshSkills(current: AcpConnection, active: AcpSession, options: StartSessionOptions): Promise<SkillsReloadOutcome> {
    if (sessionPrefsConfirmed) captureSessionPreferences(capabilities());
    const prefs = intent;
    const commands = new Promise<void>(resolve => { onRefreshedCommands = resolve; });
    const started = performance.now();
    // ACP has no refresh cancellation acknowledgement. Keep the queue behind
    // the request until the CLI responds or the connection closes.
    const slow = setTimeout(() => {
      if (conn === current && session === active) {
        sessionSend?.({ type: 'message', msgId: randomUUID(), msgType: 'system',
          content: 'Antigravity is still waiting for the CLI to refresh skills. Inputs remain queued.' });
      }
    }, deps.timeoutMs ?? 30_000);
    let catalogDeadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const resumed = await driver.resume(current.agent, active.sessionId, options);
      assertSession(current, active);
      sessionState = resumed.resumeSessionResponse ?? {};
      const caps = capabilities();
      sessionPrefsConfirmed = (prefs.model === undefined || caps.currentModel === prefs.model)
        && (prefs.effort === undefined || caps.currentEffort === prefs.effort)
        && (prefs.nativeMode === undefined || sessionState.modes?.currentModeId === prefs.nativeMode);
      if (!sessionPrefsConfirmed) throw new Error('Antigravity did not confirm the current preferences after skill refresh');
      await Promise.race([
        commands,
        new Promise<never>((_, reject) => {
          catalogDeadline = setTimeout(() => reject(new Error('Antigravity did not publish a refreshed skill catalog')), deps.timeoutMs ?? 2_000);
        }),
      ]);
      assertSession(current, active);
      sessionSend?.({ type: 'capabilities', ...capabilities(true), confirmedPrefs: {} });
      serverLog('info', ANTIGRAVITY_PROVIDER, `Skill refresh confirmed in ${Math.round(performance.now() - started)} ms`);
      return { reloaded: true, ok: true };
    } catch (error) {
      return { reloaded: true, ok: false, error: (error as Error).message };
    } finally {
      clearTimeout(slow);
      clearTimeout(catalogDeadline);
      onRefreshedCommands = undefined;
    }
  }
  function validatePreferences(prefs: AgentPrefs) {
    const caps = capabilities();
    for (const [key, value] of Object.entries(prefs)) {
      if (value === undefined) continue;
      const values = key === 'model' ? caps.models.map(option => option.value)
        : key === 'effort' ? caps.effortLevels.map(option => option.value)
        : key === 'nativeMode' ? sessionState.modes?.availableModes.map(mode => mode.id) ?? [] : [];
      if (values.includes(value)) continue;
      if (key === 'nativeMode' && value === requiredWorkerMode) {
        throw new Error('Antigravity did not advertise ACP Auto mode for this worker. Check whether the account and platform support Auto mode.');
      }
      throw new AgentInitializationError(`Antigravity does not support saved preference ${key}=${value}. Select an advertised value or reconnect to remove this saved preference before sending a prompt.`, savedPrefRecovery(key as ConfigEditKey, value));
    }
  }
  async function reconcilePreferences(current: AcpConnection, active: AcpSession, requested: AgentPrefs, configuring = false, signal?: AbortSignal) {
    assertSession(current, active);
    const prefs = isConsultant
      ? { model: requested.model, effort: requested.effort, nativeMode: consultantPlanMode(sessionState.modes ?? undefined) }
      : requested;
    let mutationAttempted = false;
    const validate = (selection: AgentPrefs) => {
      try { validatePreferences(selection); }
      catch (error) {
        // Only pre-mutation failures are safe config-control rejections. Once
        // a model setter ran, a dependent failure must retain the queue barrier.
        if (configuring && !mutationAttempted) throw new ConfigControlRejectedError((error as Error).message);
        throw error;
      }
    };
    // Model owns the available effort choices. Validate independent keys now;
    // dependent selections must use the preceding setter's full snapshot.
    validate(Object.fromEntries(Object.entries(prefs).filter(([key]) => key !== 'effort' && key !== 'nativeMode')));
    const activeDriver = driver;
    for (const key of ['model', 'effort', 'nativeMode'] as const) {
      signal?.throwIfAborted();
      const value = prefs[key];
      if (value === undefined) continue;
      validate({ [key]: value });
      if (key === 'nativeMode') {
        if (sessionState.modes?.currentModeId === value) continue;
        const confirmation = new Promise<void>((resolve, reject) => { modeConfirmation = { target: value, resolve, reject }; });
        const gate = modeConfirmation;
        try {
          mutationAttempted = true;
          await bounded(Promise.all([activeDriver.setMode(current.agent, active, value), confirmation]), 'native mode confirmation', current);
        } catch (error) {
          // A partial confirmation may already have updated the session
          // snapshot. Retire it before any unsolicited capability report.
          if (configuring) close(current);
          throw error;
        } finally { if (modeConfirmation === gate) modeConfirmation = undefined; }
        assertSession(current, active);
        if (sessionState.modes?.currentModeId !== value) throw new Error('Antigravity did not confirm native mode');
      } else {
        const category = key === 'model' ? 'model' : 'thought_level';
        const selected = () => { const option = sessionState.configOptions?.find(o => o.category === category && o.type === 'select'); return option?.type === 'select' ? option.currentValue : undefined; };
        if (selected() === value) continue;
        const id = configOptionIdForCategory(sessionState.configOptions, category)!;
        mutationAttempted = true;
        await bounded(activeDriver.setConfigOption(current.agent, active, id, value), `${key} confirmation`, current);
        assertSession(current, active);
        if (selected() !== value) throw new Error(`Antigravity did not confirm saved preference ${key}=${value}`);
      }
    }
    signal?.throwIfAborted();
    // A later option may change an earlier selection. Confirm the complete set.
    validate(prefs);
    const caps = capabilities();
    if ((prefs.model !== undefined && caps.currentModel !== prefs.model)
      || (prefs.effort !== undefined && caps.currentEffort !== prefs.effort)
      || (prefs.nativeMode !== undefined && sessionState.modes?.currentModeId !== prefs.nativeMode)) {
      throw new Error('Antigravity did not confirm all saved preferences');
    }
  }
  function rememberPersonalChoice() {
    fs.writeFileSync(path.join(root!, 'personal-sign-in.json'), JSON.stringify({ method: ANTIGRAVITY.authMethod }), { mode: 0o600 });
  }
  function startManualSignIn(cwd: string, send: SendFn) {
    const attempt: NonNullable<typeof manualAttempt> = { abort: new AbortController(), id: randomUUID() };
    manualAttempt = attempt;
    const { signal } = attempt.abort;
    const timer = setTimeout(() => attempt.abort.abort(new Error('Antigravity sign-in timed out.')), deps.timeoutMs ?? 180_000);
    const cancelVerification = () => close();
    signal.addEventListener('abort', cancelVerification, { once: true });
    attempt.task = (async () => {
      let launchError: string | undefined;
      try {
        const initial = await connect(cwd, appIdentity);
        signal.throwIfAborted();
        await reusingSignIn?.catch(() => {});
        assertCurrent(initial);
        if (!authenticated) {
          close(initial);
          let login: ManualLogin;
          try {
            login = deps.openManualLogin!({ root: root!, cwd, signal, onUrl: url => {
              attempt.submit = code => login.submit(code);
              send({ type: 'auth_login_prompt', provider: ANTIGRAVITY_PROVIDER, manualAttemptId: attempt.id,
                verificationUri: url, prefilledUri: url, userCode: '' });
            } });
          } catch (error) {
            launchError = (error as Error).message;
            throw error;
          }
          await login.done;
          signal.throwIfAborted();
          attempt.submit = undefined;
          const current = await connect(cwd, appIdentity);
          try { await prepareSession(current, cwd, savedRestoreId); }
          catch (error) {
            if (!authenticated || !(error instanceof AgentInitializationError)) throw error;
            // A valid sign-in can still require saved preference recovery.
            forgetSession();
          }
          signal.throwIfAborted();
          assertCurrent(current);
          postManualLoginConnection = current;
        }
        rememberPersonalChoice();
        send({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: true });
      } catch {
        close();
        const reason = signal.reason;
        send({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: false,
          ...(reason === 'cancelled' ? { cancelled: true } : {
            error: reason instanceof Error ? reason.message : launchError ?? 'Personal Google sign-in failed. Log in again to retry.',
          }) });
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancelVerification);
        manualAttempt = undefined;
        loginPending = false;
      }
    })();
  }
  const backend: ServerBackend = ownConversationRestore({
    refreshAccountStatus: createAntigravityQuotaRefresh(deps.readUsage),
    reloadSkillsRequiresIdle: true,
    async reloadSkills() {
      await preparingSession?.catch(() => {});
      if (!authenticated || !conn || conn.signal.aborted || !session || !sessionOptions
        || loginPending || activeTurn || !initialized?.agentCapabilities?.sessionCapabilities?.resume) {
        return { reloaded: false, ok: true };
      }
      const pending = refreshingSkills ??= refreshSkills(conn, session, sessionOptions);
      try { return await pending; }
      finally { if (refreshingSkills === pending) refreshingSkills = undefined; }
    },
    bindSessionSend(send) { sessionSend = send; },
    resolvePermission: permission.resolvePermission,
    configRequiresIdle: () => true,
    async readCachedWorktreePrefs(model, signal) {
      const scope = preferenceCacheScope;
      const current = conn;
      const cache = modelCache;
      const unavailable = () => unavailableWorktreePrefs(ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE);
      if (!scope || !cache || !authenticated || !current || current.signal.aborted) return unavailable();
      const read = async (key: string) => {
        const { hit, value } = await cache.get(key, ANTIGRAVITY_PROVIDER);
        return hit && Array.isArray(value) ? value as ProviderCapabilities['models'] : undefined;
      };
      signal.throwIfAborted();
      const models = await read(scope);
      const efforts = model && models?.some(option => option.value === model)
        ? await read(JSON.stringify([scope, model])) : undefined;
      signal.throwIfAborted();
      if (scope !== preferenceCacheScope || current !== conn || current.signal.aborted || !authenticated) return unavailable();
      return {
        model: worktreePrefOptions(models, ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE),
        effort: worktreePrefOptions(efforts, models?.length
          ? 'No cached effort options are available for this model. You can use the provider default.'
          : ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE),
      };
    },
    async gatherCapabilities(cwd, _id, savedIntent, cache, appId, restoreContext, _worktreePrefs, role) {
      await refreshingSkills;
      isConsultant = role === CONSULTANT_ROLE;
      modelCache = cache;
      const current = await connect(cwd, appId);
      assertCurrent(current);
      requiredWorkerMode = role === AUTOPILOT_WORKER_ROLE ? AUTO_MODE : undefined;
      if (savedIntent !== undefined || requiredWorkerMode || isConsultant) {
        intent = { ...savedIntent, ...(requiredWorkerMode ? { nativeMode: requiredWorkerMode } : {}) };
      }
      savedRestoreId = restoreContext?.lastSdkSessionId;
      // Persist only the user's choice, not credentials. authenticate selects the
      // same method on a new process; the official CLI may reuse its keyring.
      try { await reusePersonalChoice(current, cwd, savedRestoreId); }
      catch (error) {
        const cause = error instanceof Error ? error.cause ?? error : error;
        if (deps.openManualLogin && !(cause instanceof RequestError && cause.code === RequestError.authRequired().code)) throw error;
        if (authenticated || (conn && conn !== current)) throw error;
        return capabilities();
      }
      assertCurrent(current);
      if (authenticated) {
        const active = await prepareSession(current, cwd, restoreContext?.lastSdkSessionId);
        assertSession(current, active);
      }
      return capabilities(true);
    },
    startLogin(cwd, send) {
      if (loginPending) return;
      loginPending = true;
      if (deps.openManualLogin) { startManualSignIn(cwd, send); return; }
      const generation = reusingSignIn ? loginGeneration : ++loginGeneration;
      let owned: AcpConnection | undefined;
      void connect(cwd, appIdentity).then(async current => {
        if (generation !== loginGeneration) throw new Error('Antigravity sign-in was cancelled');
        owned = current;
        await reusingSignIn?.catch(() => {});
        assertCurrent(current);
        if (!authenticated) await authenticate(current, deps.timeoutMs ?? 180_000, generation);
      }).then(() => {
        if (generation !== loginGeneration) return;
        assertCurrent(owned!);
        rememberPersonalChoice();
        send({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: true });
      }).catch(() => {
        if (generation === loginGeneration) {
          if (owned) close(owned);
          send({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: false, error: 'Personal Google sign-in failed. Retry to continue; no other authentication method was selected.' });
        }
      }).finally(() => { if (generation === loginGeneration) loginPending = false; });
    },
    cancelLogin() {
      if (!loginPending) return;
      if (manualAttempt) { manualAttempt.abort.abort('cancelled'); return; }
      loginPending = false; loginGeneration++; close();
      sessionSend?.({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: false, cancelled: true });
    },
    submitLoginCode(attemptId, code) {
      const attempt = manualAttempt;
      if (!attempt || attempt.id !== attemptId || attempt.abort.signal.aborted || !attempt.submit || !validAntigravityLoginCode(code)) return;
      const submit = attempt.submit;
      attempt.submit = undefined;
      submit(code);
    },
    // The successful authenticate applies to this live connection. Main's
    // post-login refresh must not destroy it and force a second sign-in.
    reconnect() {
      if (postManualLoginConnection && postManualLoginConnection === conn) { postManualLoginConnection = undefined; return; }
      if (!authenticated || session || activeTurn || modeConfirmation) close();
    },
    hasStoppedConversation: () => stoppedSession !== undefined,
    onConfigurationReadback(key, reconcile) {
      configurationReadback = { key, reconcile };
      stoppedSession ??= configuredConversation;
      close();
    },
    async restoreStoppedConversation() {
      const target = stoppedSession;
      if (!target) return;
      const connecting = connect(target.cwd, appIdentity);
      const owner = conn;
      const restoring = (async () => {
        const current = await connecting;
        assertCurrent(current);
        try {
          await reusePersonalChoice(current, target.cwd, target.id);
        } catch (error) {
          const cause = error instanceof Error ? error.cause ?? error : error;
          if (conn === current && cause instanceof RequestError && cause.code === RequestError.authRequired().code) {
            sessionSend?.({ type: 'auth_required', provider: ANTIGRAVITY_PROVIDER });
            throw new Error('Antigravity personal Google sign-in is required', { cause: error });
          }
          throw error;
        }
        assertCurrent(current);
        if (!authenticated) {
          sessionSend?.({ type: 'auth_required', provider: ANTIGRAVITY_PROVIDER });
          throw new Error('Antigravity personal Google sign-in is required to restore the conversation');
        }
        await prepareSession(current, target.cwd, target.id);
        assertCurrent(current);
        const readback = configurationReadback;
        if (readback) {
          const caps = capabilities();
          const observed = readback.key === CONFIG_EDIT_KEYS.MODEL ? caps.currentModel
            : readback.key === CONFIG_EDIT_KEYS.EFFORT ? caps.currentEffort : sessionState.modes?.currentModeId;
          if (observed === undefined) throw new Error(`Antigravity did not report the effective ${readback.key}`);
          intent = { ...intent, [readback.key]: observed };
          configurationReadback = undefined;
          sessionSend?.({ type: 'capabilities', ...capabilities(true) });
          readback.reconcile();
        }
        if (stoppedSession === target) stoppedSession = undefined;
      })();
      await (owner ? bounded(restoring, 'conversation restore', owner, deps.timeoutMs ?? 25_000) : restoring);
    },
    async configure(edit, send, signal) {
      if (isConsultant && edit.key !== CONFIG_EDIT_KEYS.MODEL && edit.key !== CONFIG_EDIT_KEYS.EFFORT) {
        throw new ConfigControlRejectedError('Antigravity consultant permissions are locked');
      }
      if (preparingSession) {
        try { await preparingSession; }
        catch (error) { throw new ConfigControlRejectedError(`Could not prepare Antigravity before configuration: ${String(error)}`); }
      }
      signal?.throwIfAborted();
      const next = { ...intent, [edit.key]: edit.value };
      if (!conn || !session || conn.signal.aborted) throw new ConfigControlRejectedError('Antigravity session is not ready for configuration');
      const current = conn;
      const active = session;
      if (sessionOptions) configuredConversation = { cwd: sessionOptions.cwd, id: active.sessionId };
      await reconcilePreferences(current, active, next, true, signal);
      assertSession(current, active);
      signal?.throwIfAborted();
      intent = next;
      send({ type: 'capabilities', ...capabilities(true) });
    },
    async query(input, send) {
      if (conn?.signal.aborted) close(conn);
      const turn = { cwd: input.cwd, stopping: false } as NonNullable<typeof activeTurn>;
      const generation = epoch;
      activeTurn = turn;
      const deliver: SendFn = message => { if (activeTurn === turn && epoch === generation && !turn.stopping) send(message); };
      try {
        if (input.configEdit) { await backend.configure!(input.configEdit, send); return; }
        if (!acceptsAntigravityPromptSource(input.inputMessage?.source)) throw new Error(ANTIGRAVITY.inputError);
        if (input.invocation) throw new Error('Antigravity ACP does not support source-bound App Skill invocations.');
        const current = await connect(input.cwd, input.appId);
        assertCurrent(current);
        await reusePersonalChoice(current, input.cwd, input.restoreContext?.lastSdkSessionId ?? input.resume);
        assertCurrent(current);
        if (!authenticated) throw new Error('Sign in with your personal Google account before sending a prompt');
        if (input.prompt.trim() === `/${CLEAR_COMMAND.name}`
          && (!input.inputMessage || input.inputMessage.source.kind === AGENT_INPUT_SOURCE.AGENT_VIEW)
          && !input.images?.length && !input.attachments?.length) {
          if (epoch !== generation || activeTurn !== turn || turn.stopping) throw new Error('Antigravity turn was cancelled before dispatch');
          if (preparingSession || modeConfirmation) throw new Error('Antigravity session is still being prepared');
          if (sessionPrefsConfirmed) captureSessionPreferences(capabilities());
          // Queued inputs may still carry the discarded ID after the null patch.
          ignoreRestoreContext = true;
          lastSessionId = undefined;
          stoppedSession = undefined;
          send({ type: 'context_patch', patch: { lastSdkSessionId: null } });
          send({ type: 'status', contextUsage: null });
          forgetSession();
          try {
            await prepareSession(current, input.cwd);
          } catch (error) {
            if (conn === current && activeTurn === turn) forgetSession();
            throw error;
          }
          deliver({ type: 'capabilities', ...capabilities(true) });
          deliver({ type: 'message', msgId: `m-${randomUUID().slice(0, 8)}`, msgType: 'system', content: 'Antigravity context cleared.' });
          return;
        }
        const active = await prepareSession(current, input.cwd, input.restoreContext?.lastSdkSessionId ?? input.resume);
        assertSession(current, active);
        if (epoch !== generation || activeTurn !== turn || turn.stopping) throw new Error('Antigravity turn was cancelled before dispatch');
        sessionSend?.({ type: 'capabilities', ...capabilities(true) });
        const activeDriver = driver;
        send({ type: 'context_patch', patch: { lastSdkSessionId: active.sessionId } });
        send({ type: 'status', state: 'streaming', sessionId: active.sessionId });
        turn.completion = activeDriver.drivePromptTurn(current.agent, active, modelInputPrompt(input, input.prompt), deliver, input.images, input.attachments, () => {
          assertSession(current, active);
          if (activeTurn !== turn || turn.stopping) throw new Error('Antigravity turn was cancelled before prompt');
          turn.permissionSend = deliver;
          input.bindWorkInterrupt?.(() => backend.stop());
        });
        await turn.completion;
      } catch (error) {
        if (activeTurn === turn && !turn.stopping && (epoch === generation || !conn)) {
          if (!authenticated) send({ type: 'auth_required', provider: ANTIGRAVITY_PROVIDER });
          // Advertise available alternatives without rewriting the rejected
          // saved choice through the renderer's capability persistence path.
          else if (session && error instanceof AgentInitializationError) send({ type: 'capabilities', ...capabilities(), confirmedPrefs: {} });
          send({ type: 'error', error: error instanceof Error ? error.message : String(error) });
        }
      }
      finally {
        if (activeTurn === turn) { activeTurn = undefined; permission.cancelAll(); send({ type: 'status', state: 'idle' }); }
      }
    },
    async stop() {
      const turn = activeTurn, current = conn, active = session, oldChild = child;
      if (!turn || !current) return;
      stoppedSession = undefined;
      turn.stopping = true;
      permission.cancelAll();
      let failure: unknown;
      try {
        if (active && turn.completion) {
          await current.agent.notify(methods.agent.session.cancel, { sessionId: active.sessionId });
          const reason = await bounded(turn.completion, 'cancellation', current, deps.timeoutMs ?? 10_000);
          if (reason !== 'cancelled') throw new Error(`Antigravity cancel failed: expected cancelled, received ${reason}`);
        }
      } catch (error) { failure = error; }
      finally {
        // ACP updates carry a session ID, not a turn ID. Fence late output by
        // retiring this connection; preserve the ID for resume, never new.
        const owned = conn === current;
        close(current, false);
        try {
          if (oldChild) await stopProcess(oldChild, 'Antigravity CLI');
        } catch (terminationError) {
          failure = failure
            ? new AggregateError([failure, terminationError], 'Antigravity cancellation and CLI termination failed')
            : terminationError;
        }
        if (owned && !failure && active && active.sessionId === lastSessionId) stoppedSession = { cwd: turn.cwd, id: active.sessionId };
      }
      if (failure) throw failure;
    },
    resetSession() { stoppedSession = undefined; close(); lastSessionId = undefined; ignoreRestoreContext = false; },
    dispose() {
      stoppedSession = undefined; loginGeneration++; loginPending = false;
      const task = manualAttempt?.task;
      manualAttempt?.abort.abort('cancelled');
      close();
      return task;
    },
  });
  return backend;
}
