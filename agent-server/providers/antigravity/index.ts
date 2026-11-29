import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { methods, type AgentApp, type Stream, type InitializeResponse } from '@agentclientprotocol/sdk/unstable';
import { ANTIGRAVITY } from '@shared/antigravity';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import { AGENT_INPUT_SOURCE } from '@shared/agent-input';
import { PERMISSION_CONTROL_STRATEGIES } from '@shared/permission-controls';
import type { ProviderCapabilities, ServerBackend, SendFn } from '../types';
import { openAcpConnection, spawnAgentStdio, type AcpConnection } from '../acp/connection';
import { createSessionDriver, type AcpSession } from '../acp/client';
import { createPermissionBridge } from '../acp/permission';
import { mapSessionCapabilitiesWithCurrent, configOptionIdForCategory, type AcpSessionCapabilitiesInput } from '../acp/capabilities';
import { antigravityRoot, antigravityArgs, antigravityEnv, resolveAntigravityBinary } from './runtime';

interface Dependencies {
  /** Protocol fixture only; production always uses the verified official binary. */
  openAgent?: () => { target: AgentApp | Stream; child?: ChildProcess };
  root?: (appId: string) => string;
  timeoutMs?: number;
}

const authMethod = {
  kind: 'oauth',
  instructions: [{ label: 'Use your personal Google account. The official CLI may reuse its saved sign-in or open your browser. Shelf selects personal OAuth only; confirm the account and plan before sending a prompt.' }],
};

/** Interactive personal OAuth adapter. Credentials remain owned by the CLI. */
export function createAntigravityBackend(deps: Dependencies = {}): ServerBackend {
  let conn: AcpConnection | undefined;
  let child: ChildProcess | undefined;
  let initialized: InitializeResponse | undefined;
  let opening: Promise<AcpConnection> | undefined;
  let root: string | undefined;
  let appIdentity: string | undefined;
  let authenticated = false;
  let loginPending = false;
  let loginGeneration = 0;
  let session: AcpSession | undefined;
  let sessionState: AcpSessionCapabilitiesInput = {};
  let sessionSend: SendFn | undefined;
  let turnSend: SendFn | null = null;
  let running: Promise<unknown> | undefined;
  const permission = createPermissionBridge(() => turnSend);
  const driver = createSessionDriver({ onStateChange: (id, change) => {
    if (session?.sessionId !== id) return;
    if (change.kind === 'config_options') sessionState.configOptions = change.configOptions;
    else if (sessionState.modes) sessionState.modes = { ...sessionState.modes, currentModeId: change.currentModeId };
    sessionSend?.({ type: 'capabilities', ...capabilities() });
  } });
  function capabilities(): ProviderCapabilities {
    const caps = mapSessionCapabilitiesWithCurrent({ ...sessionState,
      availableCommands: session ? driver.getAvailableCommands(session.sessionId) : [] });
    return { ...caps, permissionModes: [], authMethod, authRequired: !authenticated,
      permissionControl: { strategy: PERMISSION_CONTROL_STRATEGIES.NATIVE,
        ...(sessionState.modes ? { mode: { label: 'Mode', currentValue: sessionState.modes.currentModeId,
          options: sessionState.modes.availableModes.map(m => ({ value: m.id, displayName: m.name })) } } : {}) } };
  }
  function close() {
    authenticated = false;
    permission.cancelAll();
    if (session) driver.forget(session.sessionId);
    session = undefined; sessionState = {}; initialized = undefined;
    const old = conn; conn = undefined;
    old?.close(); child?.kill(); child = undefined;
  }
  async function bounded<T>(promise: Promise<T>, label: string, ms = deps.timeoutMs ?? 30_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([promise, new Promise<never>((_, reject) => {
        timer = setTimeout(() => { close(); reject(new Error(`Antigravity ${label} timed out`)); }, ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function connect(cwd: string, appId?: string): Promise<AcpConnection> {
    if (conn && !conn.signal.aborted) return conn;
    if (opening) return opening;
    opening = (async () => {
      if (!appId) throw new Error('Antigravity requires a Shelf app identity');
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
      const opened = deps.openAgent?.() ?? (() => {
        const spawned = spawnAgentStdio(resolveAntigravityBinary(root!), antigravityArgs(root!), { cwd, env: antigravityEnv(process.env) });
        return { target: spawned.stream, child: spawned.child };
      })();
      child = opened.child;
      const current = openAcpConnection(opened.target, { name: 'shelf', onRequestPermission: permission.onRequestPermission, onSessionUpdate: driver.onSessionUpdate });
      conn = current;
      child?.once('error', error => current.close(error));
      child?.once('exit', () => current.close());
      initialized = await bounded(current.initialized, 'initialize');
      if (!initialized.authMethods?.some(method => method.id === ANTIGRAVITY.authMethod)) throw new Error('Antigravity does not offer personal Google OAuth');
      void current.closed.then(() => { if (conn === current) close(); });
      return current;
    })().catch(error => { close(); throw error; }).finally(() => { opening = undefined; });
    return opening;
  }
  async function authenticate(current: AcpConnection, timeoutMs = deps.timeoutMs ?? 180_000) {
    await bounded(current.agent.request(methods.agent.authenticate, { methodId: ANTIGRAVITY.authMethod }), 'personal sign-in', timeoutMs);
    if (conn !== current || current.signal.aborted) throw new Error('Antigravity connection changed during sign-in');
    authenticated = true;
  }
  async function reusePersonalChoice(current: AcpConnection) {
    if (authenticated || loginPending || !root) return;
    const marker = path.join(root, 'personal-sign-in.json');
    if (!fs.existsSync(marker)) return;
    let selected;
    try { selected = JSON.parse(fs.readFileSync(marker, 'utf8')); }
    catch { throw new Error('Antigravity saved sign-in choice is invalid'); }
    // Capability RPC has a 30s deadline. An expired saved login returns to the
    // explicit login pane rather than leaving a browser flow running behind it.
    if (selected.method === ANTIGRAVITY.authMethod) await authenticate(current, deps.timeoutMs ?? 25_000);
  }
  async function ensureSession(cwd: string, appId?: string, resumeId?: string | null) {
    const current = await connect(cwd, appId);
    await reusePersonalChoice(current);
    if (!authenticated) throw new Error('Sign in with your personal Google account before sending a prompt');
    if (!session) {
      if (resumeId) {
        if (initialized?.agentCapabilities?.sessionCapabilities?.resume) session = await bounded(driver.resume(current.agent, resumeId, { cwd }), 'session restore');
        else if (initialized?.agentCapabilities?.loadSession) session = await bounded(driver.load(current.agent, resumeId, { cwd }), 'session restore');
        else throw new Error('Antigravity cannot restore this conversation');
      } else session = await bounded(driver.startNew(current.agent, { cwd }), 'session creation');
      sessionState = session.newSessionResponse ?? session.resumeSessionResponse ?? session.loadSessionResponse ?? {};
      sessionSend?.({ type: 'context_patch', patch: { lastSdkSessionId: session.sessionId } });
      sessionSend?.({ type: 'capabilities', ...capabilities() });
    }
    return { current, session };
  }
  const backend: ServerBackend = {
    bindSessionSend(send) { sessionSend = send; },
    resolvePermission: permission.resolvePermission,
    async gatherCapabilities(cwd, _id, _models, _intent, _cache, appId) {
      const current = await connect(cwd, appId);
      // Persist only the user's choice, not credentials. authenticate selects the
      // same method on a new process; the official CLI may reuse its keyring.
      try { await reusePersonalChoice(current); } catch { return capabilities(); }
      return capabilities();
    },
    startLogin(cwd, send) {
      if (loginPending) return;
      loginPending = true;
      const generation = ++loginGeneration;
      void connect(cwd, appIdentity).then(current => authenticate(current)).then(() => {
        if (generation !== loginGeneration) return;
        fs.writeFileSync(path.join(root!, 'personal-sign-in.json'), JSON.stringify({ method: ANTIGRAVITY.authMethod }), { mode: 0o600 });
        send({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: true });
      }).catch(() => {
        if (generation === loginGeneration) {
          close();
          send({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: false, error: 'Personal Google sign-in failed. Retry to continue; no other authentication method was selected.' });
        }
      }).finally(() => { if (generation === loginGeneration) loginPending = false; });
    },
    cancelLogin() {
      if (!loginPending) return;
      loginPending = false; loginGeneration++; close();
      sessionSend?.({ type: 'auth_login_done', provider: ANTIGRAVITY_PROVIDER, ok: false, cancelled: true });
    },
    // The successful authenticate applies to this live connection. Main's
    // post-login refresh must not destroy it and force a second sign-in.
    reconnect() { if (!authenticated) close(); },
    async configure(edit, send) {
      if (!conn || !session) throw new Error('Send a message before changing Antigravity session options');
      if (edit.key === 'nativeMode') await driver.setMode(conn.agent, session, edit.value);
      else {
        const category = edit.key === 'model' ? 'model' : edit.key === 'effort' ? 'thought_level' : undefined;
        const id = category && configOptionIdForCategory(sessionState.configOptions, category);
        if (!id) throw new Error('Antigravity does not expose this setting');
        await driver.setConfigOption(conn.agent, session, id, edit.value);
      }
      send({ type: 'capabilities', ...capabilities() });
    },
    async query(input, send) {
      try {
        if (input.configEdit) { await backend.configure!(input.configEdit, send); return; }
        if (input.inputMessage?.source.kind !== AGENT_INPUT_SOURCE.AGENT_VIEW || input.invocation) throw new Error(ANTIGRAVITY.inputError);
        const { current, session: active } = await ensureSession(input.cwd, input.appId, input.restoreContext?.lastSdkSessionId ?? input.resume);
        turnSend = send;
        send({ type: 'context_patch', patch: { lastSdkSessionId: active.sessionId } });
        send({ type: 'status', state: 'streaming', sessionId: active.sessionId });
        running = driver.drivePromptTurn(current.agent, active, input.prompt, send, input.images, input.attachments);
        await running;
      } catch (error) {
        if (!authenticated) send({ type: 'auth_required', provider: ANTIGRAVITY_PROVIDER });
        send({ type: 'error', error: error instanceof Error ? error.message : String(error) });
      }
      finally { running = undefined; turnSend = null; permission.cancelAll(); send({ type: 'status', state: 'idle' }); }
    },
    async stop() {
      permission.cancelAll();
      if (!conn || !session || !running) return;
      await conn.agent.notify(methods.agent.session.cancel, { sessionId: session.sessionId });
      await bounded(running, 'cancellation', deps.timeoutMs ?? 10_000);
    },
    resetSession() { if (session) driver.forget(session.sessionId); session = undefined; sessionState = {}; },
    dispose() { loginGeneration++; loginPending = false; close(); },
  };
  return backend;
}
