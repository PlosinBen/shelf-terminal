import { NOTES_TOOL } from '@shared/markdown-note';
import { CONSULTANT_ROLE, CONSULTATION_TOOL } from '@shared/agent-consultation';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import * as fs from 'node:fs';
import { skillPayloadDigest } from '@shared/skill-payload';
import { SKILL_INVOCATION, SKILL_COMMAND_ERROR } from '@shared/skill-invocation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';
import { CODEX_PROVIDER } from '@shared/agent-providers';
import { CODEX_PLAN_UPDATED } from './app-server-translate';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import { CODEX_AUTH_DISPLAY_NAME } from '../codex-shared/auth';
import { CODEX_PLAN_LOG_TAG, createCodexBackend } from './index';
import { createSendQueue } from '../../send-queue';
import { createSessionConfigControl } from '../../session-config-control';
import type { ConfigControlUpdate } from '@shared/agent-config-control';
import type { LoginRpc } from '../codex-shared/app-server-login';
import type { ModelCacheClient, OutgoingMessage } from '../types';
import { createModelCache } from '../../model-cache';
import { setLogSink, type ServerLogMessage } from '../../server-logger';
import { createShelfMcpLifecycle, ShelfMcpStartupError } from '../../shelf-mcp-lifecycle';
import { SHELF_MCP_FAILURE, SHELF_MCP_STATE } from '@shared/shelf-mcp';
// Lifecycle tests use fake app-server processes, not a main bootstrap channel.
vi.mock('../../shelf-mcp', () => ({ getSharedShelfMcp: async () => null }));

const fixture = vi.hoisted(() => ({ root: null as string | null }));
vi.mock('../shared', async original => ({ ...(await original<typeof import('../shared')>()), resolveSkillsPluginRoot: () => fixture.root }));
afterEach(() => { if (fixture.root) fs.rmSync(fixture.root, { recursive: true, force: true }); fixture.root = null; });

interface RequestCall {
  method: string;
  params?: unknown;
}

function turnCompleted(
  id: string,
  status = 'completed',
  error: Record<string, unknown> | null = null,
  durationMs = 12,
) {
  return {
    threadId: 'thread-1',
    turn: { id, status, error, durationMs },
  };
}

function selectableModels(...alternates: string[]) {
  return {
    'model/list': () => ({
      data: ['gpt-5.6-sol', ...alternates].map((model, index) => ({
        id: model, model, displayName: model, isDefault: index === 0,
      })),
      nextCursor: null,
    }),
  };
}

class FakeAppServer {
  calls: RequestCall[] = [];
  closed = false;
  settings: Record<string, any> = { model: 'gpt-5.6-sol', effort: null, approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' }, activePermissionProfile: { id: ':workspace' }, collaborationMode: { mode: 'default' } };
  private notifications = new Map<string, (params: unknown) => void>();
  private requestHandlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>();
  private handlers = new Map<string, (params?: unknown) => unknown | Promise<unknown>>();

  constructor(handlers: Record<string, (params?: unknown) => unknown | Promise<unknown>> = {}) {
    for (const [method, handler] of Object.entries(handlers)) this.handlers.set(method, handler);
  }

  async request<T = unknown>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    const handler = this.handlers.get(method);
    if (handler) return await handler(params) as T;
    if (method === 'initialize') return {} as T;
    if (method === 'config/read') return { config: {} } as T;
    if (method === 'thread/start' || method === 'thread/resume') {
      const p = params as Record<string, any>;
      this.settings.model = p.model ?? this.settings.model;
      this.settings.effort = p.config?.model_reasoning_effort ?? this.settings.effort;
      this.settings.approvalPolicy = p.approvalPolicy ?? this.settings.approvalPolicy;
      if (p.permissions) this.settings.activePermissionProfile = { id: p.permissions };
      return { ...this.settings, reasoningEffort: this.settings.effort, sandbox: this.settings.sandboxPolicy, thread: { id: p.threadId ?? 'thread-1' } } as T;
    }
    if (method === 'permissionProfile/list') return { data: [':workspace', ':read-only', ':danger-full-access'].map(id => ({ id, allowed: true })), nextCursor: null } as T;
    if (method === 'collaborationMode/list') return { data: [{ mode: 'default', name: 'Default' }, { mode: 'plan', name: 'Plan' }] } as T;
    if (method === 'configRequirements/read') return { requirements: null } as T;
    if (method === 'thread/settings/update') {
      const p = params as Record<string, any>;
      const before = JSON.stringify(this.settings);
      for (const key of ['model', 'effort', 'approvalPolicy', 'collaborationMode']) if (p[key] !== undefined) this.settings[key] = p[key];
      if (p.permissions) this.settings.activePermissionProfile = { id: p.permissions };
      if (before !== JSON.stringify(this.settings)) this.fire('thread/settings/updated', { threadId: p.threadId, threadSettings: { ...this.settings } });
      return {} as T;
    }
    if (method === 'turn/start') {
      this.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      this.fire('item/agentMessage/delta', { itemId: 'm1', delta: 'hel' });
      this.fire('item/agentMessage/delta', { itemId: 'm1', delta: 'lo' });
      this.fire('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'hello' } });
      this.fire('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 129_200 }, last: { inputTokens: 129_000, totalTokens: 129_200 }, modelContextWindow: 258_400 } });
      this.fire('turn/completed', turnCompleted('turn-1'));
      return { turn: { id: 'turn-1' } } as T;
    }
    if (method === 'model/list') {
      return {
        data: [
          {
            id: 'model-1',
            model: 'gpt-5.6-sol',
            displayName: 'GPT-5.6 Sol',
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'ultra', description: '' }],
          },
        ],
        nextCursor: null,
      } as T;
    }
    if (method === 'account/read') {
      return {
        account: { type: 'chatgpt', planType: 'plus' },
        requiresOpenaiAuth: true,
      } as T;
    }
    if (method === 'mcpServerStatus/list') return { data: [{ name: 'shelf', authStatus: 'authorized' }], nextCursor: null } as T;
    if (method === 'skills/list') return { data: [{ cwd: '/repo', skills: [{ name: 'skill-a', shortDescription: 'does A' }], errors: [] }] } as T;
    if (method === 'account/rateLimits/read') {
      return { rateLimitsByLimitId: { codex: { primary: { usedPercent: 7, resetsAt: Date.now() + 604_800_000 } } } } as T;
    }
    if (method === 'account/usage/read') return { totalTokens: 12345, requests: 9 } as T;
    if (method === 'gitDiffToRemote') return { diff: 'diff --git a/a.ts b/a.ts\n+hello' } as T;
    if (method === 'thread/goal/get') return { goal: { objective: 'ship it', status: 'in_progress', tokenBudget: 5000 } } as T;
    if (method === 'thread/goal/set') return {} as T;
    if (method === 'thread/goal/clear') return {} as T;
    if (method === 'thread/name/set') return {} as T;
    if (method === 'account/logout') return {} as T;
    if (method === 'review/start') {
      this.fire('item/completed', { item: { id: 'review-1', type: 'agentMessage', text: 'reviewed' } });
      this.fire('turn/completed', turnCompleted('review-turn'));
      return { turn: { id: 'review-turn' } } as T;
    }
    if (method === 'thread/compact/start') {
      this.fire('item/completed', { item: { id: 'compact-1', type: 'contextCompaction' } });
      this.fire('turn/completed', turnCompleted('compact-turn'));
      return { turn: { id: 'compact-turn' } } as T;
    }
    if (method === 'turn/interrupt') {
      const p = params as Record<string, unknown>;
      if (typeof p.turnId !== 'string') throw new Error('Invalid request: missing field turnId');
      this.fire('turn/completed', turnCompleted('turn-1', 'interrupted'));
      return {} as T;
    }
    throw new Error(`unexpected method ${method}`);
  }

  onNotification(method: string, handler: (params: unknown) => void): void {
    this.notifications.set(method, handler);
  }

  onRequest(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void {
    this.requestHandlers.set(method, handler);
  }

  async serverRequest(method: string, params: unknown): Promise<unknown> {
    const handler = this.requestHandlers.get(method);
    if (!handler) throw new Error(`missing request handler ${method}`);
    return await handler(params);
  }

  fire(method: string, params: unknown): void {
    this.notifications.get(method)?.(params);
  }

  close(): void {
    this.closed = true;
  }

  async terminate(): Promise<void> {
    this.close();
  }
}

function fakeRpc(): LoginRpc & { fireCompleted: (success: boolean) => void } {
  const notif = new Map<string, (p: unknown) => void>();
  return {
    async request<T>(method: string): Promise<T> {
      if (method === 'initialize') return {} as T;
      if (method === 'account/login/start') {
        return {
          type: 'chatgptDeviceCode',
          loginId: 'login-1',
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode: 'ABCD-1234',
        } as T;
      }
      throw new Error(`unexpected method ${method}`);
    },
    onNotification(method, handler) { notif.set(method, handler); },
    close: vi.fn(),
    fireCompleted(success: boolean) { notif.get('account/login/completed')?.({ success }); },
  };
}

function restoreContext(lastSdkSessionId: string) {
  return {
    sessionId: 'session-1',
    provider: CODEX_PROVIDER,
    lastSdkSessionId,
    updatedAt: 1,
  };
}

function dispatcherCatalog(now?: () => number): ModelCacheClient {
  const store = createModelCache({ ttlMs: 100, now });
  return {
    async get(key, provider) {
      const value = store.get(`${key}:${provider}`);
      return { hit: value !== undefined, value };
    },
    put(key, provider, value) { store.put(`${key}:${provider}`, value); },
  };
}

describe('Codex official app-server backend lifecycle', () => {
  it('shares a visible parent catalog through preparation, child initialization and the first turn', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-codex-catalog-'));
    fs.writeFileSync(path.join(home, 'auth.json'), '{}');
    vi.stubEnv('CODEX_HOME', home);
    const cache = dispatcherCatalog(() => 0);
    const parentClient = new FakeAppServer();
    const prepClient = new FakeAppServer();
    const childClient = new FakeAppServer();
    const createPreparation = vi.fn(() => prepClient);
    const parent = createCodexBackend({ createAppServer: () => parentClient });
    const preparation = createCodexBackend({ createAppServer: createPreparation });
    const child = createCodexBackend({ createAppServer: () => childClient });
    const prefs = { model: 'gpt-5.6-sol', effort: 'ultra' };
    try {
      await parent.gatherCapabilities!('/parent', undefined, undefined, cache);
      await expect(preparation.queryPreferenceOptions!({ cwd: '/parent', signal: new AbortController().signal }, prefs, cache))
        .resolves.toMatchObject({
          model: { options: [{ value: prefs.model }] },
          effort: { options: [{ value: 'low' }, { value: 'ultra' }] },
        });
      await expect(child.gatherCapabilities!('/child', undefined, prefs, cache, undefined, undefined, prefs))
        .resolves.toMatchObject({ currentModel: prefs.model, currentEffort: prefs.effort });
      await child.query({ cwd: '/child', prompt: 'first task' }, () => {});
      expect(parentClient.calls.filter(call => call.method === 'model/list')).toEqual([
        { method: 'model/list', params: { includeHidden: false } },
      ]);
      expect(childClient.calls).toContainEqual({ method: 'account/read', params: { refreshToken: false } });
      expect(childClient.calls).toContainEqual({ method: 'thread/start', params: expect.objectContaining({
        cwd: '/child', model: prefs.model, config: expect.objectContaining({ model_reasoning_effort: prefs.effort }),
      }) });
      expect(childClient.calls.filter(call => call.method === 'turn/start')).toHaveLength(1);
      expect({
        preferenceClients: createPreparation.mock.calls.length,
        preferenceLists: prepClient.calls.filter(call => call.method === 'model/list').length,
        childLists: childClient.calls.filter(call => call.method === 'model/list').length,
      }).toEqual({ preferenceClients: 0, preferenceLists: 0, childLists: 0 });
    } finally {
      parent.dispose();
      preparation.dispose();
      child.dispose();
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('discovers hidden models on a miss and reads the preview cwd for an implicit model', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-codex-catalog-'));
    fs.writeFileSync(path.join(home, 'auth.json'), '{}');
    vi.stubEnv('CODEX_HOME', home);
    const cache = dispatcherCatalog(() => 0);
    const client = new FakeAppServer({
      'model/list': params => ({
        data: (params as { includeHidden: boolean }).includeHidden
          ? [{ model: 'visible' }, { model: 'hidden', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }] }]
          : [{ model: 'visible', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }],
      }),
      'config/read': () => ({ config: { model: 'visible' } }),
    });
    const backend = createCodexBackend({ createAppServer: () => client });
    const context = { cwd: '/preview', signal: new AbortController().signal };
    try {
      await backend.queryPreferenceOptions!(context, {}, cache);
      await expect(backend.queryPreferenceOptions!(context, { model: 'hidden' }, cache))
        .resolves.toMatchObject({ effort: { options: [{ value: 'ultra' }] } });
      client.calls.length = 0;
      await expect(backend.queryPreferenceOptions!(context, { model: 'hidden' }, cache))
        .resolves.toMatchObject({ effort: { options: [{ value: 'ultra' }] } });
      expect(client.calls).toEqual([]);
      await expect(backend.queryPreferenceOptions!({ ...context, cwd: '/another-checkout' }, {}, cache))
        .resolves.toMatchObject({
          model: { options: [{ value: 'visible' }] },
          effort: { options: [{ value: 'low' }] },
        });
      expect(client.calls).toEqual([
        { method: 'initialize', params: expect.anything() },
        { method: 'account/read', params: { refreshToken: false } },
        { method: 'config/read', params: { cwd: '/another-checkout', includeLayers: false } },
      ]);
    } finally {
      backend.dispose();
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('uses live discovery after TTL expiry, after credential changes and across config homes', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-codex-catalog-'));
    const authFile = path.join(home, 'auth.json');
    const otherHome = path.join(home, 'other');
    fs.mkdirSync(otherHome);
    fs.writeFileSync(authFile, '{}');
    fs.writeFileSync(path.join(otherHome, 'auth.json'), '{}');
    vi.stubEnv('CODEX_HOME', home);
    let now = 0;
    const cache = dispatcherCatalog(() => now);
    const client = new FakeAppServer();
    const createAppServer = vi.fn(() => client);
    const backend = createCodexBackend({ createAppServer });
    const query = () => backend.queryPreferenceOptions!(
      { cwd: '/preview', signal: new AbortController().signal }, { model: 'gpt-5.6-sol' }, cache,
    );
    try {
      await query();
      await query();
      expect(createAppServer).toHaveBeenCalledTimes(1);
      now = 100;
      await query();
      expect(createAppServer).toHaveBeenCalledTimes(2);
      fs.writeFileSync(authFile, '{"changed":true}');
      await query();
      expect(createAppServer).toHaveBeenCalledTimes(3);
      vi.stubEnv('CODEX_HOME', otherHome);
      await query();
      expect(createAppServer).toHaveBeenCalledTimes(4);
      vi.stubEnv('OPENAI_API_KEY', 'different-test-credential');
      await query();
      expect(createAppServer).toHaveBeenCalledTimes(5);
      fs.writeFileSync(path.join(otherHome, 'config.toml'), 'cli_auth_credentials_store = "keyring"');
      await query();
      await query();
      expect(createAppServer).toHaveBeenCalledTimes(7);
      expect(client.calls.filter(call => call.method === 'model/list')).toHaveLength(7);
    } finally {
      backend.dispose();
      vi.unstubAllEnvs();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('reads all pages on a disposable client and derives effort without a thread or bundled fallback', async () => {
    const client = new FakeAppServer({
      'model/list': params => (params as { cursor?: string }).cursor === 'more'
        ? { data: [{ model: 'second', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }] }] }
        : { data: [{ model: 'first' }], nextCursor: 'more' },
    });
    const listBundledModels = vi.fn(() => []);
    const backend = createCodexBackend({ createAppServer: () => client, listBundledModels });
    await expect(backend.queryPreferenceOptions!({ cwd: '/parent', signal: new AbortController().signal }, { model: 'second' }))
      .resolves.toMatchObject({
        model: { state: 'available', options: [{ value: 'first' }, { value: 'second' }] },
        effort: { state: 'available', options: [{ value: 'ultra' }] },
      });
    expect(client.calls.map(call => call.method)).toEqual(['initialize', 'account/read', 'model/list', 'model/list']);
    expect(client.closed).toBe(true);
    expect(listBundledModels).not.toHaveBeenCalled();
  });

  it('initializes the child model and effort together before any turn', async () => {
    const client = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => client });
    const prefs = { model: 'gpt-5.6-sol', effort: 'ultra' };
    try {
      const caps = await backend.gatherCapabilities!('/child', undefined, prefs, undefined, undefined, undefined, prefs);
      expect(caps).toMatchObject({ currentModel: prefs.model, currentEffort: prefs.effort });
      expect(client.calls).toContainEqual({ method: 'thread/start', params: expect.objectContaining({
        cwd: '/child', model: prefs.model, config: expect.objectContaining({ model_reasoning_effort: prefs.effort }),
      }) });
      expect(client.calls.some(call => call.method === 'turn/start')).toBe(false);
    } finally { backend.dispose(); }
  });
  it('forwards canonical input unchanged to turn/start', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'original' });
    if (!built.ok) throw new Error(built.error);
    try {
      await backend.query({ prompt: built.message.content, inputMessage: built.message, cwd: '/repo' }, () => {});
      expect(app.calls.find(call => call.method === 'turn/start')?.params).toMatchObject({ input: [expect.objectContaining({ type: 'text', text: 'original' })] });
      expect(built.message.content).toBe('original');
    } finally { backend.dispose(); }
  });
  let serverLogs: ServerLogMessage[];

  beforeEach(() => {
    serverLogs = [];
    setLogSink((message) => serverLogs.push(message));
  });

  it('shares a pending endpoint bootstrap without spawning duplicate app servers', async () => {
    let resolveEndpoint!: (value: { url: string; headers: Record<string, string> }) => void;
    const endpoint = new Promise<{ url: string; headers: Record<string, string> }>(resolve => { resolveEndpoint = resolve; });
    const app = new FakeAppServer();
    const createAppServer = vi.fn(() => app);
    const getShelfMcp = vi.fn(() => endpoint);
    const backend = createCodexBackend({ createAppServer, getShelfMcp });
    const first = backend.gatherCapabilities!('/repo');
    const second = backend.gatherCapabilities!('/repo');
    resolveEndpoint({ url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer endpoint-token' } });
    try {
      await Promise.all([first, second]);
      expect(getShelfMcp).toHaveBeenCalledTimes(1);
      expect(createAppServer).toHaveBeenCalledTimes(1);
    } finally { backend.dispose(); }
  });

  it('starts a new app-server thread, starts a turn, streams deltas, persists thread id, reports ctx, and idles once', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'hi', cwd: '/repo', appId: 'app-1' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'config/read', 'thread/start', 'turn/start']);
    expect(app.calls.find((call) => call.method === 'thread/start')?.params).toMatchObject({
      cwd: '/repo', sessionStartSource: 'startup',
      config: { 'features.omit_skill_descriptions': false, tools: { update_plan: { enabled: true } } },
    });
    expect(app.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
      threadId: 'thread-1',
      input: [{ type: 'text', text: 'hi', text_elements: [] }],
    });
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'thread-1' } });
    expect(out).toContainEqual({ type: 'stream', msgId: 'm1', streamType: 'text', content: 'hel' });
    expect(out).toContainEqual({ type: 'message', msgId: 'm1', msgType: 'reply', content: 'hello' });
    expect(out).toContainEqual({ type: 'status', state: 'streaming', contextUsage: { text: 'ctx: 50%', severity: 'warning' } });
    expect(out.filter((m) => m.type === 'status' && m.state === 'idle')).toHaveLength(1);
    expect(serverLogs).toContainEqual(expect.objectContaining({
      level: 'debug',
      tag: 'codex-app-server',
      msg: expect.stringContaining('turn/completed thread=thread-1 turn=turn-1 status=completed durationMs=12'),
    }));
  });

  it.each([true, false, undefined])('only defaults missing native skill description settings on resume (%s)', async explicit => {
    const app = new FakeAppServer({
      'config/read': () => {
        if (explicit === undefined) throw new Error('Config unavailable');
        return { config: { features: { omit_skill_descriptions: explicit } } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    try {
      await backend.query({ prompt: 'resume', cwd: '/project', restoreContext: restoreContext('thread-1') }, () => {});
      expect(app.calls).toContainEqual({ method: 'config/read', params: { cwd: '/project', includeLayers: false } });
      const params = app.calls.find(call => call.method === 'thread/resume')?.params as { config: Record<string, unknown> };
      expect(params.config).not.toHaveProperty(['features.omit_skill_descriptions']);
      expect(app.calls.some(call => call.method === 'turn/start')).toBe(true);
    } finally { backend.dispose(); }
  });

  it('reports transient retries only for the active turn and clears them on progress', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        const scope = { threadId: 'thread-1', turnId: 'turn-1' };
        app.fire('turn/started', { threadId: scope.threadId, turn: { id: scope.turnId } });
        const retry = { ...scope, willRetry: true, error: { message: 'Reconnecting... 1/5', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } } } };
        app.fire('error', { ...retry, turnId: 'older' });
        app.fire('error', { ...retry, willRetry: false });
        app.fire('error', retry);
        app.fire('item/agentMessage/delta', { ...scope, itemId: 'reply', delta: 'back' });
        app.fire('turn/completed', turnCompleted(scope.turnId));
        return { turn: { id: scope.turnId } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: 'work', cwd: '/repo' }, m => out.push(m));
      expect(out.filter(m => m.type === 'status' && 'runningDetail' in m)).toEqual([
        { type: 'status', runningDetail: 'Rate limited · retrying (1/5)' },
        { type: 'status', runningDetail: null },
      ]);
      const retryLogs = serverLogs.map(log => log.msg).filter(msg => msg.startsWith('retry notification'));
      expect(retryLogs).toEqual([
        expect.stringContaining('skipped {"threadId":"thread-1","turnId":"older"'),
        expect.stringContaining('"willRetry":false'),
        expect.stringContaining('forwarded {"threadId":"thread-1","turnId":"turn-1"'),
      ]);
    } finally { backend.dispose(); }
  });

  it('forwards turn plan notifications as replacement checklists including an empty snapshot', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        const snapshots = [
          [{ step: 'Inspect', status: 'inProgress' }, { step: 'Verify', status: 'pending' }],
          [{ step: 'Inspect', status: 'completed' }, { step: 'Verify', status: 'inProgress' }],
          [],
        ];
        for (const plan of snapshots) app.fire(CODEX_PLAN_UPDATED, { threadId: 'thread-1', turnId: 'turn-1', plan });
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: 'work', cwd: '/repo' }, m => out.push(m));
      expect(out.filter(m => m.type === 'plan')).toEqual([
        { type: 'plan', content: '- [~] Inspect\n- [ ] Verify' },
        { type: 'plan', content: '- [x] Inspect\n- [~] Verify' },
        { type: 'plan', content: '' },
      ]);
    } finally { backend.dispose(); }
  });

  it('traces plan receipt, output, rejection and no-sink drops without task content', async () => {
    const payload = { threadId: 'thread-1', turnId: 'turn-1', plan: [{ step: 'private-task', status: 'pending' }] };
    const app = new FakeAppServer({ 'turn/start': () => {
      app.fire(CODEX_PLAN_UPDATED, payload);
      app.fire(CODEX_PLAN_UPDATED, { ...payload, plan: [] });
      app.fire(CODEX_PLAN_UPDATED, { ...payload, plan: null });
      app.fire('turn/completed', turnCompleted('turn-1'));
      return { turn: { id: 'turn-1' } };
    } });
    const backend = createCodexBackend({ createAppServer: () => app });
    try {
      await backend.query({ prompt: 'test', cwd: '/repo' }, () => {});
      app.fire(CODEX_PLAN_UPDATED, payload);
      const logs = serverLogs.filter(log => log.tag === CODEX_PLAN_LOG_TAG);
      expect(logs.filter(log => log.msg.startsWith('received '))).toHaveLength(4);
      expect(logs.filter(log => log.msg.startsWith('output '))).toHaveLength(2);
      expect(logs.some(log => log.msg.includes('"contentLength":0'))).toBe(true);
      expect(logs.some(log => log.msg.startsWith('rejected '))).toBe(true);
      expect(logs.some(log => log.msg.startsWith('dropped: no output sink '))).toBe(true);
      expect(logs.every(log => log.msg.includes('"threadId":"thread-1"') && log.msg.includes('"turnId":"turn-1"'))).toBe(true);
      expect(JSON.stringify(logs)).not.toContain('private-task');
    } finally { backend.dispose(); }
  });

  it('records interrupted turn completion without surfacing it as an execution error', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-interrupted' } });
        app.fire('turn/completed', turnCompleted('turn-interrupted', 'interrupted', null, 34));
        return { turn: { id: 'turn-interrupted' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'stop', cwd: '/repo' }, (message) => out.push(message));

    expect(out.find((message) => message.type === 'error')).toBeUndefined();
    expect(serverLogs).toContainEqual(expect.objectContaining({
      level: 'debug',
      tag: 'codex-app-server',
      msg: expect.stringContaining('turn/completed thread=thread-1 turn=turn-interrupted status=interrupted durationMs=34'),
    }));
  });

  it('surfaces and records failed turn completion details', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-failed' } });
        app.fire('turn/completed', turnCompleted('turn-failed', 'failed', {
          message: 'upstream unavailable for user@example.com',
          codexErrorInfo: { type: 'upstream' },
          additionalDetails: 'request_id=req-123',
        }, 56));
        return { turn: { id: 'turn-failed' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'fail', cwd: '/repo' }, (message) => out.push(message));

    expect(out).toContainEqual({
      type: 'error',
      error: 'codex: upstream unavailable for <redacted-email>',
    });
    expect(serverLogs).toContainEqual(expect.objectContaining({
      level: 'error',
      tag: 'codex-app-server',
      msg: expect.stringMatching(/turn\/completed thread=thread-1 turn=turn-failed status=failed durationMs=56 .*upstream unavailable for <redacted-email>.*request_id=req-123/),
    }));
  });

  it('fetches and logs a fresh bounded rate-limit snapshot after a 429 completion', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-rate-limited' } });
        app.fire('turn/completed', turnCompleted('turn-rate-limited', 'failed', {
          message: 'exceeded retry limit, last status: 429 Too Many Requests',
          codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
        }, 352));
        return { turn: { id: 'turn-rate-limited' } };
      },
      'account/rateLimits/read': () => ({
        account: { email: 'must-not-log@example.com' },
        rateLimitsByLimitId: {
          codex: {
            limitId: 'codex',
            limitName: null,
            primary: {
              usedPercent: 99.6,
              windowDurationMins: 15,
              resetsAt: 1792465370,
            },
            rateLimitReachedType: 'primary',
            credits: [{ id: 'secret-credit-id' }],
          },
        },
      }),
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'retry', cwd: '/repo' }, (message) => out.push(message));

    await vi.waitFor(() => {
      expect(app.calls.filter((call) => call.method === 'account/rateLimits/read')).toHaveLength(1);
    });
    const snapshotLog = serverLogs.find((entry) => entry.msg.includes('rate-limit snapshot'));
    expect(snapshotLog).toMatchObject({ level: 'warn', tag: 'codex-app-server' });
    expect(snapshotLog?.msg).toContain('thread=thread-1 turn=turn-rate-limited');
    expect(snapshotLog?.msg).toContain('"limitId":"codex"');
    expect(snapshotLog?.msg).toContain('"usedPercent":99.6');
    expect(snapshotLog?.msg).toContain('"windowDurationMins":15');
    expect(snapshotLog?.msg).toContain('"resetsAt":1792465370');
    expect(snapshotLog?.msg).toContain('"rateLimitReachedType":"primary"');
    expect(snapshotLog?.msg).not.toContain('must-not-log@example.com');
    expect(snapshotLog?.msg).not.toContain('secret-credit-id');
    expect(out).toContainEqual({ type: 'error', error: 'codex: exceeded retry limit, last status: 429 Too Many Requests' });
    expect(out.filter((message) => message.type === 'status' && message.state === 'idle')).toHaveLength(1);
  });

  it('keeps the original 429 visible when the fresh rate-limit read fails', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-rate-limit-read-failed' } });
        app.fire('turn/completed', turnCompleted('turn-rate-limit-read-failed', 'failed', {
          message: '429 Too Many Requests',
          codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
        }));
        return { turn: { id: 'turn-rate-limit-read-failed' } };
      },
      'account/rateLimits/read': () => {
        throw new Error('lookup failed for user@example.com access_token: secret');
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'retry', cwd: '/repo' }, (message) => out.push(message));

    await vi.waitFor(() => {
      expect(serverLogs.some((entry) => entry.msg.includes('rate-limit snapshot read failed'))).toBe(true);
    });
    const warning = serverLogs.find((entry) => entry.msg.includes('rate-limit snapshot read failed'));
    expect(warning).toMatchObject({ level: 'warn', tag: 'codex-app-server' });
    expect(warning?.msg).toContain('thread=thread-1 turn=turn-rate-limit-read-failed');
    expect(warning?.msg).not.toContain('user@example.com');
    expect(warning?.msg).not.toContain('access_token: secret');
    expect(out).toContainEqual({ type: 'error', error: 'codex: 429 Too Many Requests' });
    expect(out.filter((message) => message.type === 'status' && message.state === 'idle')).toHaveLength(1);
  });

  it('fails loud when turn completion omits a valid status', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-malformed' } });
        app.fire('turn/completed', {
          threadId: 'thread-1',
          turn: { id: 'turn-malformed', durationMs: 78, error: null },
        });
        return { turn: { id: 'turn-malformed' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'malformed', cwd: '/repo' }, (message) => out.push(message));

    expect(out).toContainEqual({
      type: 'error',
      error: 'codex: app-server turn/completed returned invalid status <missing>',
    });
    expect(serverLogs).toContainEqual(expect.objectContaining({
      level: 'error',
      tag: 'codex-app-server',
      msg: expect.stringContaining('turn/completed thread=thread-1 turn=turn-malformed status=<missing> durationMs=78'),
    }));
  });

  it('resumes a persisted app-server thread id and rejects resume id mismatch', async () => {
    const ok = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => ok });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'again', cwd: '/repo', restoreContext: restoreContext('thread-existing') }, (m) => out.push(m));

    expect(ok.calls.find((call) => call.method === 'thread/resume')?.params).toMatchObject({
      threadId: 'thread-existing',
      config: { tools: { update_plan: { enabled: true } } },
    });
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'thread-existing' } });

    const mismatch = new FakeAppServer({
      'thread/resume': () => ({ thread: { id: 'fresh-thread' } }),
    });
    const mismatchBackend = createCodexBackend({ createAppServer: () => mismatch });
    const mismatchOut: OutgoingMessage[] = [];

    await mismatchBackend.query({ prompt: 'again', cwd: '/repo', restoreContext: restoreContext('missing-thread') }, (m) => mismatchOut.push(m));

    expect(mismatchOut.find((m) => m.type === 'context_patch')).toBeUndefined();
    expect(mismatchOut[0]).toMatchObject({ type: 'error', error: expect.stringMatching(/resume thread mismatch/) });
  });

  it('starts a new thread when the persisted Codex rollout no longer exists', async () => {
    const app = new FakeAppServer({
      'thread/resume': () => {
        throw new Error('codex app-server thread/resume failed: {"code":-32600,"message":"no rollout found for thread id thread-missing"}');
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query(
      { prompt: 'recover', cwd: '/repo', restoreContext: restoreContext('thread-missing') },
      (m) => out.push(m),
    );

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'config/read', 'thread/resume', 'thread/start', 'turn/start']);
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'thread-1' } });
    expect(out).toContainEqual(expect.objectContaining({
      type: 'message',
      msgType: 'system',
      content: 'Previous Codex thread was unavailable; started a new thread.',
    }));
    expect(out.find((m) => m.type === 'error')).toBeUndefined();
  });

  it('fails wake when the original rollout no longer exists', async () => {
    const app = new FakeAppServer({
      'thread/resume': () => {
        throw new Error('codex app-server thread/resume failed: {"code":-32600,"message":"no rollout found for thread id thread-missing"}');
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    backend.bindSessionSend!(message => out.push(message));
    try {
      await expect(backend.gatherCapabilities!('/repo', undefined, undefined, undefined, undefined,
        restoreContext('thread-missing'), undefined, undefined, true)).rejects.toThrow('no rollout found');
      expect(app.calls.map(call => call.method)).toContain('thread/resume');
      expect(app.calls.map(call => call.method)).not.toContain('thread/start');
      expect(out.some(message => message.type === 'context_patch')).toBe(false);
    } finally { backend.dispose(); }
  });

  it('does not hide unrelated thread/resume failures behind a new thread', async () => {
    const app = new FakeAppServer({
      'thread/resume': () => {
        throw new Error('codex app-server thread/resume failed: authentication expired');
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query(
      { prompt: 'again', cwd: '/repo', restoreContext: restoreContext('thread-existing') },
      (m) => out.push(m),
    );

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'config/read', 'thread/resume']);
    expect(out.find((m) => m.type === 'context_patch')).toBeUndefined();
    expect(out).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.stringContaining('authentication expired'),
    }));
  });

  it('sends image-only turns as app-server localImage input', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: ' ', cwd: '/repo', images: ['/tmp/a.png'] }, (m) => out.push(m));

    expect(app.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
      input: [{ type: 'localImage', path: '/tmp/a.png' }],
    });
    expect(out.find((m) => m.type === 'error')).toBeUndefined();
  });

  it('sends uploaded renderer images as app-server localImage input', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({
      prompt: 'see',
      cwd: '/repo',
      attachments: [{ kind: 'image', path: '/repo/.tmp/shelf/a.png', displayPath: '.tmp/shelf/a.png', name: 'a.png', mimeType: 'image/png' }],
    }, (m) => out.push(m));

    expect(app.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
      input: [
        { type: 'text', text: 'see', text_elements: [] },
        { type: 'localImage', path: '/repo/.tmp/shelf/a.png' },
      ],
    });
    expect(out.find((m) => m.type === 'error')).toBeUndefined();
  });

  it('rejects legacy data URI images before app-server can treat them as paths', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'see', cwd: '/repo', images: ['data:image/png;base64,QUJD'] }, (m) => out.push(m));

    expect(app.calls.find((call) => call.method === 'turn/start')).toBeUndefined();
    expect(out.find((m) => m.type === 'error')).toMatchObject({
      type: 'error',
      error: expect.stringContaining('data URL images must be uploaded'),
    });
  });

  it('sends remote image URLs as app-server image URL input', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'see', cwd: '/repo', images: ['https://example.test/a.png'] }, (m) => out.push(m));

    expect(app.calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({
      input: [
        { type: 'text', text: 'see', text_elements: [] },
        { type: 'image', url: 'https://example.test/a.png' },
      ],
    });
    expect(out.find((m) => m.type === 'error')).toBeUndefined();
  });

  it('confirms config-edit through app-server settings without starting a turn', async () => {
    const app = new FakeAppServer(selectableModels('gpt-5-codex'));
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.gatherCapabilities!('/repo');
    app.calls = [];
    await backend.query({ prompt: '', cwd: '/repo', configEdit: { key: 'model', value: 'gpt-5-codex' } }, (m) => out.push(m));

    expect(app.calls.map(call => call.method)).toEqual(['thread/settings/update']);
    expect(out.some((m) => m.type === 'capabilities' && m.currentModel === 'gpt-5-codex')).toBe(true);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'system')).toBe(true);
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
  });

  it('confirms direct settings without execution or timeline events', async () => {
    const app = new FakeAppServer(selectableModels('gpt-5-codex'));
    const backend = createCodexBackend({ createAppServer: () => app });
    try {
      await backend.gatherCapabilities!('/repo');
      app.calls = [];
      const out: OutgoingMessage[] = [];
      expect(backend.configRequiresIdle!('model')).toBe(true);
      await backend.configure!({ key: 'model', value: 'gpt-5-codex' }, m => out.push(m));
      await backend.configure!({ key: 'model', value: 'gpt-5-codex' }, m => out.push(m));
      expect(out.every(m => m.type === 'capabilities')).toBe(true);
      expect(app.calls.map(c => c.method)).toEqual(['thread/settings/update']);
    } finally { backend.dispose(); }
  });

  it('rejects concurrent turns defensively and idles the rejected turn once', async () => {
    let release!: () => void;
    const app = new FakeAppServer({
      'turn/start': async () => {
        await new Promise<void>((resolve) => { release = resolve; });
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const first: OutgoingMessage[] = [];
    const second: OutgoingMessage[] = [];
    const running = backend.query({ prompt: 'first', cwd: '/repo' }, (m) => first.push(m));
    await new Promise((resolve) => setTimeout(resolve, 0));

    await backend.query({ prompt: 'second', cwd: '/repo' }, (m) => second.push(m));
    release();
    await running;

    expect(second[0]).toMatchObject({ type: 'error', error: expect.stringMatching(/already running/) });
    expect(second.filter((m) => m.type === 'status' && m.state === 'idle')).toHaveLength(1);
  });

  it('interrupts the assigned native turn and keeps the app-server available', async () => {
    const app = new FakeAppServer({ 'turn/start': () => ({ turn: { id: 'turn-1' } }) });
    const backend = createCodexBackend({ createAppServer: () => app });
    let interrupt!: () => Promise<void>;
    const running = backend.query({ prompt: 'work', cwd: '/repo', bindWorkInterrupt: cb => { interrupt = cb; } }, () => {});
    await vi.waitFor(() => expect(interrupt).toBeTypeOf('function'));
    await interrupt();
    await running;
    await expect(interrupt()).rejects.toThrow('no longer active');
    expect(app.calls.filter(call => call.method === 'turn/interrupt').map(call => call.params)).toEqual([{ threadId: 'thread-1', turnId: 'turn-1' }]);
    expect(app.closed).toBe(false);
    backend.dispose();
  });

  it('interrupts the active app-server turn on stop and still idles once', async () => {
    let release!: () => void;
    const app = new FakeAppServer({
      'turn/start': async () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        await new Promise<void>((resolve) => { release = resolve; });
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    const running = backend.query({ prompt: 'first', cwd: '/repo' }, (m) => out.push(m));
    await new Promise((resolve) => setTimeout(resolve, 0));

    await backend.stop();
    release();
    await running;

    expect(app.calls.find((call) => call.method === 'turn/interrupt')?.params).toEqual({ threadId: 'thread-1', turnId: 'turn-1' });
    expect(out.filter((m) => m.type === 'status' && m.state === 'idle')).toHaveLength(1);
  });

  it('force-closes app-server when interrupt fails instead of reporting a false stop', async () => {
    let release!: () => void;
    const app = new FakeAppServer({
      'turn/start': async () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        await new Promise<void>((resolve) => { release = resolve; });
        return { turn: { id: 'turn-1' } };
      },
      'turn/interrupt': () => { throw new Error('interrupt transport failed'); },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const running = backend.query({ prompt: 'first', cwd: '/repo' }, () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(backend.stop()).resolves.toBeUndefined();
    release();
    await running;

    expect(app.closed).toBe(true);
  });

  it('rejects deferred settings before Stop tears down Codex, then resumes the next message', async () => {
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        return { turn: { id: 'turn-1' } };
      },
    });
    const resumed = new FakeAppServer();
    let starts = 0;
    const backend = createCodexBackend({ createAppServer: () => starts++ === 0 ? app : resumed });
    await backend.gatherCapabilities!('/repo');
    const replies: OutgoingMessage[] = [];
    const updates: ConfigControlUpdate[] = [];
    const queue = createSendQueue({
      handle: async (m: { clientMsgId: string }) => backend.query({ prompt: m.clientMsgId, cwd: '/repo', restoreContext: restoreContext('thread-1') }, m => replies.push(m)),
      emitSnapshot: () => {}, terminateExecution: () => {}, onHandleError: (_msg, err) => { throw err; },
    });
    const control = createSessionConfigControl(queue, update => updates.push(update));
    try {
      queue.enqueue({ clientMsgId: 'first' });
      await vi.waitFor(() => expect(app.calls.some(c => c.method === 'turn/start')).toBe(true));
      const pending = control({ requestId: 'setting', key: 'effort', value: 'ultra' }, backend);
      expect(updates.at(-1)?.state).toBe('deferred');
      await queue.stop(() => backend.stop()); await pending;
      expect(updates.map(u => u.state)).toEqual(['deferred', 'rejected']);
      expect(app.closed).toBe(true);
      expect(app.calls.some(c => c.method === 'thread/settings/update')).toBe(false);
      queue.enqueue({ clientMsgId: 'second' });
      await vi.waitFor(() => expect(replies).toContainEqual(expect.objectContaining({ type: 'message', content: 'hello' })));
      expect(resumed.calls.some(c => c.method === 'thread/resume')).toBe(true);
    } finally { backend.dispose(); }
  });

  it('keeps the stopped Codex View available for a setting change and its next prompt', async () => {
    const app = new FakeAppServer({
      ...selectableModels('next-model'),
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        return { turn: { id: 'turn-1' } };
      },
    });
    let finishResume!: () => void;
    const resumeGate = new Promise<void>(resolve => { finishResume = resolve; });
    const resumed: FakeAppServer = new FakeAppServer({ 'thread/resume': async () => {
      await resumeGate;
      return { ...resumed.settings, reasoningEffort: resumed.settings.effort, sandbox: resumed.settings.sandboxPolicy, thread: { id: 'thread-1' } };
    } });
    let starts = 0;
    const backend = createCodexBackend({ createAppServer: () => starts++ === 0 ? app : resumed });
    await backend.gatherCapabilities!('/repo');
    const updates: ConfigControlUpdate[] = [];
    const replies: OutgoingMessage[] = [];
    const queue = createSendQueue({
      prepare: () => backend.ensureConversation?.(),
      handle: async (m: { clientMsgId: string }) => backend.query({ prompt: m.clientMsgId, cwd: '/repo' }, reply => replies.push(reply)),
      emitSnapshot: () => {}, terminateExecution: () => {}, onHandleError: (_msg, err) => { throw err; },
    });
    const configure = createSessionConfigControl(queue, update => updates.push(update));
    try {
      queue.enqueue({ clientMsgId: 'interrupted' });
      await vi.waitFor(() => expect(app.calls.some(call => call.method === 'turn/start')).toBe(true));
      await queue.stop(() => backend.stop(), backend.warmConversation);
      expect(app.closed).toBe(true);
      const pending = configure({ requestId: 'setting', key: 'model', value: 'next-model' }, backend);
      queue.enqueue({ clientMsgId: 'next' });
      await vi.waitFor(() => expect(resumed.calls.map(call => call.method)).toContain('thread/resume'));
      expect(resumed.calls.map(call => call.method)).not.toContain('thread/settings/update');
      expect(resumed.calls.map(call => call.method)).not.toContain('turn/start');
      expect(backend.canHibernate!()).toBe(false);
      finishResume();
      await pending;
      await vi.waitFor(() => expect(queue.snapshot()).toEqual([]));
      expect(updates.at(-1)?.state).toBe('confirmed');
      expect(replies).toContainEqual(expect.objectContaining({ type: 'message', content: 'hello' }));
      expect(resumed.calls.filter(call => call.method === 'turn/start')).toHaveLength(1);
      expect(resumed.settings.model).toBe('next-model');
    } finally { backend.dispose(); }
  });

  it('reads back an unconfirmed setting before releasing the queue and retries a failed resume', async () => {
    const app = new FakeAppServer({ 'thread/settings/update': () => new Promise(() => {}) });
    const failed = new FakeAppServer({ 'thread/resume': () => { throw new Error('resume unavailable'); } });
    const resumed = new FakeAppServer();
    resumed.settings.effort = 'ultra';
    const apps = [app, failed, resumed];
    const backend = createCodexBackend({ createAppServer: () => apps.shift()! });
    const updates: ConfigControlUpdate[] = [];
    const replies: OutgoingMessage[] = [];
    const terminateExecution = vi.fn();
    const queue = createSendQueue({
      handle: async (m: { clientMsgId: string; executionId?: string }) => backend.query({ prompt: m.clientMsgId, cwd: '/repo' }, reply => replies.push(reply)),
      emitSnapshot: () => {}, terminateExecution, onHandleError: (_msg, err) => { throw err; },
    });
    const configure = createSessionConfigControl(queue, update => updates.push(update));
    try {
      await backend.gatherCapabilities!('/repo');
      backend.bindSessionSend!(event => replies.push(event));
      const pending = configure({ requestId: 'setting', key: 'effort', value: 'ultra' }, backend);
      await vi.waitFor(() => expect(app.calls.map(call => call.method)).toContain('thread/settings/update'));
      queue.enqueue({ clientMsgId: 'old', executionId: 'old-execution' });
      await queue.stop(() => backend.stop());
      await expect(backend.ensureConversation!()).rejects.toThrow('resume unavailable');
      await pending;
      expect(updates.at(-1)?.state).toBe('uncertain');
      expect(queue.snapshot()).toEqual([]);
      expect(terminateExecution).toHaveBeenCalledExactlyOnceWith('old-execution', expect.stringContaining('before provider dispatch'));
      expect(failed.calls.some(call => call.method === 'thread/start')).toBe(false);
      await backend.ensureConversation!();
      expect(resumed.calls.some(call => call.method === 'turn/start')).toBe(false);
      queue.enqueue({ clientMsgId: 'next' });
      await vi.waitFor(() => expect(queue.snapshot()).toEqual([]));
      expect(resumed.calls.map(call => call.method)).toContain('thread/resume');
      expect(resumed.calls.filter(call => call.method === 'thread/settings/update')).toHaveLength(0);
      expect(resumed.calls.filter(call => call.method === 'turn/start')).toHaveLength(1);
      expect(replies).toContainEqual(expect.objectContaining({ type: 'capabilities', currentEffort: 'ultra' }));
    } finally { backend.dispose(); }
  });

  it('force-closes when interrupt never acknowledges', async () => {
    vi.useFakeTimers();
    const app = new FakeAppServer({
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        return { turn: { id: 'turn-1' } };
      },
      'turn/interrupt': () => new Promise(() => {}),
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    try {
      const running = backend.query({ prompt: 'first', cwd: '/repo' }, () => {});
      await vi.advanceTimersByTimeAsync(0);
      const stopped = backend.stop();
      await vi.advanceTimersByTimeAsync(10000);
      await stopped; await running;
      expect(app.closed).toBe(true);
    } finally { backend.dispose(); vi.useRealTimers(); }
  });

  it('force-closes idle app-server and reconnects on the next turn', async () => {
    const apps = [new FakeAppServer(), new FakeAppServer()];
    let appIndex = 0;
    const backend = createCodexBackend({ createAppServer: () => apps[appIndex++] });

    await backend.query({ prompt: 'first', cwd: '/repo' }, () => {});
    await expect(backend.stop()).resolves.toBeUndefined();
    await backend.query({
      prompt: 'second', cwd: '/repo', restoreContext: restoreContext('thread-1'),
    }, () => {});

    expect(apps[0].closed).toBe(true);
    expect(apps[1].calls.some((call) => call.method === 'thread/resume')).toBe(true);
    backend.dispose();
  });

  it('bridges command execution approval requests to Shelf permission UI and returns the decision', async () => {
    let approval!: Promise<unknown>;
    let release!: () => void;
    const finish = new Promise<void>((resolve) => { release = resolve; });
    const app = new FakeAppServer({
      'turn/start': async () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        approval = app.serverRequest('item/commandExecution/requestApproval', {
          threadId: 'thread-1',
          executionId: 'turn-1',
          itemId: 'cmd-1',
          approvalId: 'approval-1',
          command: 'touch a.txt',
          cwd: '/repo',
          reason: 'write file',
          commandActions: [{ type: 'create_file' }],
        });
        await approval;
        await finish;
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    const running = backend.query({ prompt: 'write file', cwd: '/repo' }, (m) => out.push(m));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(out).toContainEqual({
      type: 'permission_request',
      toolUseId: 'approval-1',
      toolName: 'Command',
      input: { command: 'touch a.txt', cwd: '/repo', reason: 'write file', commandActions: [{ type: 'create_file' }] },
    });
    backend.resolvePermission!('approval-1', true, undefined, 'session');
    await expect(approval).resolves.toEqual({ decision: 'acceptForSession' });
    release();
    await running;
  });

  it('forwards all file cards with stable IDs from started through declined', async () => {
    const changes = ['/repo/a.ts', '/repo-other/b.ts'].map(path => ({ path, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' }));
    const app = new FakeAppServer({ 'turn/start': async () => {
      app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      app.fire('item/started', { item: { id: 'files', type: 'fileChange', status: 'inProgress', changes } });
      app.fire('item/completed', { item: { id: 'files', type: 'fileChange', status: 'declined', changes } });
      app.fire('turn/completed', turnCompleted('turn-1'));
      return { turn: { id: 'turn-1' } };
    } });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: 'edit files', cwd: '/repo' }, m => out.push(m));
    const cards = out.filter((m): m is Extract<OutgoingMessage, { msgType: 'fold_diff' }> => m.type === 'message' && m.msgType === 'fold_diff');
    expect(cards).toHaveLength(4);
    expect(cards.slice(0, 2).map(m => m.subtitle)).toEqual(['a.ts', '/repo-other/b.ts']);
    expect(cards.slice(0, 2).map(m => m.msgId)).toEqual(cards.slice(2).map(m => m.msgId));
    expect(cards.slice(2).map(m => m.errorMessage)).toEqual(['File change declined', 'File change declined']);
  });

  it('uses commandExecution outputDelta as command card result when completed item has no aggregate output', async () => {
    const app = new FakeAppServer({
      'turn/start': async () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        app.fire('item/started', {
          item: {
            id: 'cmd-1',
            type: 'commandExecution',
            command: 'git status --short',
            status: 'inProgress',
            aggregatedOutput: null,
            exitCode: null,
          },
        });
        app.fire('item/commandExecution/outputDelta', {
          threadId: 'thread-1',
          executionId: 'turn-1',
          itemId: 'cmd-1',
          delta: ' M file.txt\n',
        });
        app.fire('item/completed', {
          item: {
            id: 'cmd-1',
            type: 'commandExecution',
            command: 'git status --short',
            status: 'completed',
            aggregatedOutput: null,
            exitCode: 0,
          },
        });
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'check status', cwd: '/repo' }, (m) => out.push(m));

    expect(out).toContainEqual({
      type: 'message',
      msgId: 'cmd-1',
      msgType: 'fold_code',
      label: 'Command',
      subtitle: 'git status --short',
      body: { content: ' M file.txt\n' },
    });
  });

  it('renders reasoning only after app-server reasoning deltas provide content', async () => {
    const app = new FakeAppServer({
      'turn/start': async () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        app.fire('item/started', {
          item: { id: 'reason-1', type: 'reasoning', summary: [], content: [] },
        });
        app.fire('item/reasoning/summaryTextDelta', {
          threadId: 'thread-1',
          executionId: 'turn-1',
          itemId: 'reason-1',
          delta: 'checking state',
          summaryIndex: 0,
        });
        app.fire('item/completed', {
          item: { id: 'reason-1', type: 'reasoning', summary: [], content: [] },
        });
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'think', cwd: '/repo' }, (m) => out.push(m));

    expect(out.filter((m) => m.type === 'message' && m.msgId === 'reason-1')).toEqual([
      {
        type: 'message',
        msgId: 'reason-1',
        msgType: 'fold_text',
        label: 'Reasoning',
        body: { content: 'checking state', tone: 'muted' },
      },
      {
        type: 'message',
        msgId: 'reason-1',
        msgType: 'fold_text',
        label: 'Reasoning',
        body: { content: 'checking state', tone: 'muted' },
      },
    ]);
  });

  it('bridges file change and permission profile approvals with deny/allow responses', async () => {
    let fileApproval!: Promise<unknown>;
    let permissionApproval!: Promise<unknown>;
    let release!: () => void;
    const finish = new Promise<void>((resolve) => { release = resolve; });
    const app = new FakeAppServer({
      'turn/start': async () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        fileApproval = app.serverRequest('item/fileChange/requestApproval', {
          threadId: 'thread-1',
          executionId: 'turn-1',
          itemId: 'file-1',
          reason: 'apply patch',
          grantRoot: '/repo',
        });
        await fileApproval;
        permissionApproval = app.serverRequest('item/permissions/requestApproval', {
          threadId: 'thread-1',
          executionId: 'turn-1',
          itemId: 'perm-1',
          cwd: '/repo',
          reason: 'network',
          permissions: { network: { enabled: true }, fileSystem: null },
        });
        await permissionApproval;
        await finish;
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    const running = backend.query({ prompt: 'patch and network', cwd: '/repo' }, (m) => out.push(m));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(out.some((m) => m.type === 'permission_request' && m.toolUseId === 'file-1')).toBe(true);
    backend.resolvePermission!('file-1', false, 'no');
    await expect(fileApproval).resolves.toEqual({ decision: 'decline' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(out.some((m) => m.type === 'permission_request' && m.toolUseId === 'perm-1')).toBe(true);
    backend.resolvePermission!('perm-1', true, undefined, 'once');
    await expect(permissionApproval).resolves.toEqual({
      permissions: { network: { enabled: true } },
      scope: 'turn',
      strictAutoReview: false,
    });
    release();
    await running;
  });

  it.each([
    [undefined, ':workspace'],
    [':read-only', ':workspace'],
    [':workspace', ':workspace'],
    [':danger-full-access', ':danger-full-access'],
  ])('confirms worker profile %s as %s with never-ask on recovery', async (saved, effective) => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app, getShelfMcp: async () => ({ url: 'http://localhost:9/mcp' }) });
    const caps = await backend.gatherCapabilities!('/repo', undefined, { nativeApproval: 'on-request', nativePermission: saved }, undefined, 'app-1',
      { sessionId: 'view', provider: 'codex', updatedAt: 0, lastSdkSessionId: 'thread-1' },
      undefined, AUTOPILOT_WORKER_ROLE);
    expect(caps.permissionControl).toMatchObject({ permission: { currentValue: effective }, approval: { currentValue: 'never' } });
    expect(app.calls).toContainEqual(expect.objectContaining({
      method: 'thread/resume', params: expect.objectContaining({ permissions: effective, approvalPolicy: 'never' }),
    }));
    const resume = app.calls.find(call => call.method === 'thread/resume')!;
    expect(resume.params).toHaveProperty('config.mcp_servers.shelf.tools', {
      shelf_report_progress: { approval_mode: 'approve' },
      shelf_submit_result: { approval_mode: 'approve' },
    });
    backend.dispose();
  });

  it('reports app-server model/list capabilities and uses native effort and independent permission intent', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });

    const caps = await backend.gatherCapabilities!(
      '/repo',
      undefined,
      { model: 'gpt-5.6-sol', effort: 'ultra', nativePermission: ':read-only', nativeApproval: 'never' },
      undefined,
      'app-1',
    );

    expect(app.calls.map((call) => call.method)).toEqual(expect.arrayContaining(['initialize', 'account/read', 'model/list', 'permissionProfile/list', 'thread/start']));
    expect(caps.models.map((m) => m.value)).toEqual(['gpt-5.6-sol']);
    expect(caps.models[0].effortLevels?.map((e) => e.value)).toEqual(['low', 'ultra']);
    expect((caps as unknown as Record<string, unknown>).currentModel).toBe('gpt-5.6-sol');
    expect((caps as unknown as Record<string, unknown>).currentEffort).toBe('ultra');
    expect(caps.permissionControl).toMatchObject({ strategy: 'native', permission: { currentValue: ':read-only' }, approval: { currentValue: 'never' } });
    expect(caps.confirmedPrefs).toEqual({});
    expect(caps.slashCommands.map((cmd) => cmd.name)).toEqual([
      'status',
      'usage',
      'mcp',
      'skills',
      'skill',
      'compact',
      'clear',
      'new',
      'review',
      'diff',
      'goal',
      'rename',
      'logout',
      'ps',
      'stop',
      'clean',
    ]);
  });

  it('resumes during initialization and omits unset prefs on both init and subsequent turns', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => out.push(message));
    await backend.gatherCapabilities!('/repo', 'session', {}, undefined, undefined, restoreContext('saved-thread'));
    const resume = app.calls.find(call => call.method === 'thread/resume')!.params as Record<string, unknown>;
    expect(resume).toMatchObject({ threadId: 'saved-thread', cwd: '/repo' });
    for (const key of ['model', 'effort', 'permissions', 'approvalPolicy', 'sandbox']) expect(resume).not.toHaveProperty(key);
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'saved-thread' } });
    await backend.query({ prompt: 'hi', cwd: '/repo' }, message => out.push(message));
    expect(app.calls.filter(call => call.method === 'thread/resume')).toHaveLength(1);
    expect(app.calls.find(call => call.method === 'turn/start')!.params).not.toHaveProperty('effort');
  });

  it('does not silently replace an invalid saved model with the first catalog entry', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    await expect(backend.gatherCapabilities!('/repo', undefined, { model: 'retired' })).rejects.toThrow('saved model');
    expect(app.calls.some(call => call.method === 'thread/start')).toBe(false);
  });

  it.each(['model', 'effort', 'nativeMode', 'nativePermission', 'nativeApproval'] as const)('classifies saved %s and can reinitialize with only that field omitted', async key => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const intent = { [key]: 'retired' };
    await expect(backend.gatherCapabilities!('/repo', undefined, intent))
      .rejects.toMatchObject({ recovery: { kind: 'clear_saved_pref', key, savedValue: 'retired' } });
    backend.reconnect!();
    app.calls = [];
    await expect(backend.gatherCapabilities!('/repo', undefined, {}, undefined, undefined, restoreContext('same-thread'))).resolves.toBeDefined();
    const resume = app.calls.find(call => call.method === 'thread/resume')!.params as Record<string, unknown>;
    expect(resume.threadId).toBe('same-thread');
    for (const field of ['model', 'effort', 'permissions', 'approvalPolicy']) expect(resume).not.toHaveProperty(field);
    backend.dispose();
  });

  it('reports auth required before listing models when app-server has no OpenAI account', async () => {
    const app = new FakeAppServer({
      'account/read': () => ({ account: null, requiresOpenaiAuth: true }),
    });
    const backend = createCodexBackend({ createAppServer: () => app });

    const caps = await backend.gatherCapabilities!('/repo', undefined, undefined, undefined, 'app-1');

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'account/read']);
    expect(caps).toMatchObject({
      authRequired: true,
      authMethod: {
        kind: 'oauth',
        instructions: [{ label: 'Sign in with your ChatGPT account (device code)' }],
      },
    });
  });

  it('does not require OpenAI auth when the active app-server provider does not need it', async () => {
    const app = new FakeAppServer({
      'account/read': () => ({ account: null, requiresOpenaiAuth: false }),
    });
    const backend = createCodexBackend({ createAppServer: () => app });

    const caps = await backend.gatherCapabilities!('/repo', undefined, undefined, undefined, 'app-1');

    expect(app.calls.map((call) => call.method)).toEqual(expect.arrayContaining(['initialize', 'account/read', 'model/list', 'permissionProfile/list', 'thread/start']));
    expect(caps.authRequired).not.toBe(true);
  });

  it('fails loudly when account/read does not return a definitive auth state', async () => {
    const app = new FakeAppServer({
      'account/read': () => ({ account: null }),
    });
    const backend = createCodexBackend({ createAppServer: () => app });

    await expect(backend.gatherCapabilities!('/repo', undefined, undefined, undefined, 'app-1'))
      .rejects.toThrow('account/read returned an invalid auth state');
  });

  it('respawns app-server on reconnect so the post-login probe reads fresh credentials', async () => {
    const beforeLogin = new FakeAppServer({
      'account/read': () => ({ account: null, requiresOpenaiAuth: true }),
    });
    const afterLogin = new FakeAppServer();
    const createAppServer = vi.fn()
      .mockReturnValueOnce(beforeLogin)
      .mockReturnValueOnce(afterLogin);
    const backend = createCodexBackend({ createAppServer });

    await expect(backend.gatherCapabilities!('/repo', undefined, undefined, undefined, 'app-1'))
      .resolves.toMatchObject({ authRequired: true });
    backend.reconnect!();
    const caps = await backend.gatherCapabilities!('/repo', undefined, undefined, undefined, 'app-1');

    expect(beforeLogin.closed).toBe(true);
    expect(createAppServer).toHaveBeenCalledTimes(2);
    expect(caps.authRequired).not.toBe(true);
  });

  it('confirms typed config slashes through the same native settings route', async () => {
    const app = new FakeAppServer(selectableModels('gpt-5-codex'));
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.gatherCapabilities!('/repo');
    app.calls = [];
    await backend.query({ prompt: '/model gpt-5-codex', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.map(call => call.method)).toEqual(['thread/settings/update']);
    expect(out.some((m) => m.type === 'capabilities' && m.currentModel === 'gpt-5-codex')).toBe(true);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'system')).toBe(true);
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
  });

  it('routes /mcp and /skills to app-server list routes', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/mcp', cwd: '/repo', appId: 'app-1' }, (m) => out.push(m));
    await backend.query({ prompt: '/skills', cwd: '/repo', appId: 'app-1' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'mcpServerStatus/list', 'skills/list']);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('`shelf`'))).toBe(true);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('`skill-a`'))).toBe(true);
  });

  it('reports /status locally after app-server initialization', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.gatherCapabilities!('/repo', undefined, { model: 'gpt-5.6-sol' });
    app.calls.length = 0;
    await backend.query({ prompt: '/status', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls).toEqual([]);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('gpt-5.6-sol'))).toBe(true);
  });

  it('routes /usage to app-server account usage and rate-limit routes', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/usage', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'account/rateLimits/read', 'account/usage/read']);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('7d: 93%'))).toBe(true);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('Total tokens: 12,345'))).toBe(true);
  });

  it('clears persisted app-server context locally', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/clear', cwd: '/repo', restoreContext: restoreContext('thread-1') }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize']);
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
    expect(out.some((m) => m.type === 'message' && m.msgType === 'system' && m.content.includes('Cleared'))).toBe(true);
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
  });

  it('starts a new local Codex thread context with /new', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/new', cwd: '/repo', restoreContext: restoreContext('thread-1') }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize']);
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
    expect(out.some((m) => m.type === 'message' && m.msgType === 'system' && m.content.includes('new Codex thread'))).toBe(true);
  });

  it('routes /compact through thread/compact/start', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/compact', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'config/read', 'thread/start', 'thread/compact/start']);
    expect(out).toContainEqual({ type: 'message', msgId: 'compact-1', msgType: 'system', content: 'Context compacted.' });
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
  });

  it('routes /review through review/start for uncommitted changes', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/review', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.find((call) => call.method === 'review/start')?.params).toMatchObject({
      threadId: 'thread-1',
      target: { type: 'uncommittedChanges' },
    });
    expect(out).toContainEqual({ type: 'message', msgId: 'review-1', msgType: 'reply', content: 'reviewed' });
  });

  it('routes /diff through gitDiffToRemote without starting a thread', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/diff', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize', 'gitDiffToRemote']);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('```diff'))).toBe(true);
  });

  it('gets, sets, and clears Codex goals through thread goal routes', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/goal', cwd: '/repo' }, (m) => out.push(m));
    await backend.query({ prompt: '/goal finish slash commands', cwd: '/repo' }, (m) => out.push(m));
    await backend.query({ prompt: '/goal clear', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual([
      'initialize',
      'config/read',
      'thread/start',
      'thread/goal/get',
      'thread/goal/set',
      'thread/goal/clear',
    ]);
    expect(app.calls.find((call) => call.method === 'thread/goal/set')?.params).toMatchObject({ objective: 'finish slash commands' });
    expect(out.some((m) => m.type === 'message' && m.msgType === 'reply' && m.content.includes('ship it'))).toBe(true);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'system' && m.content.includes('Cleared Codex goal'))).toBe(true);
  });

  it('routes /rename and /logout through app-server account/thread routes', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/rename focused work', cwd: '/repo' }, (m) => out.push(m));
    await backend.query({ prompt: '/logout', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.find((call) => call.method === 'thread/name/set')?.params).toMatchObject({ threadId: 'thread-1', name: 'focused work' });
    expect(app.calls.some((call) => call.method === 'account/logout')).toBe(true);
    expect(out).toContainEqual({ type: 'status', accountChanged: true, rateLimits: [], credits: null });
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
  });

  it('surfaces app-server schema gaps for background-task slash commands', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: '/ps', cwd: '/repo' }, (m) => out.push(m));
    await backend.query({ prompt: '/stop', cwd: '/repo' }, (m) => out.push(m));
    await backend.query({ prompt: '/clean', cwd: '/repo' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize']);
    expect(out.filter((m) => m.type === 'message' && m.msgType === 'error' && m.content.includes('not available'))).toHaveLength(3);
  });

  it('declares isolated config home and SDK HOME-scoped skill target until app-server skill roots are finalized', () => {
    const backend = createCodexBackend();
    expect(backend.configHome!('app-1')).toBe(path.join(os.homedir(), '.shelf', 'apps', 'app-1', 'codex'));
    expect(backend.skillTarget!('app-1')).toBe(path.join(os.homedir(), '.shelf', 'apps', 'app-1', 'codex-home', '.agents', 'skills'));
    expect(backend.configHome!(undefined)).toBeUndefined();
    expect(backend.skillTarget!(undefined)).toBeUndefined();
  });

  it('continues app-server turns after listener failure without registering a replacement shelf', async () => {
    const app = new FakeAppServer();
    const report = vi.fn();
    const lifecycle = createShelfMcpLifecycle({
      start: async () => { throw new ShelfMcpStartupError(SHELF_MCP_FAILURE.LISTENER, new Error('bind failed')); },
      report, log: vi.fn(),
    });
    const backend = createCodexBackend({
      createAppServer: () => app, getShelfMcp: lifecycle.getEndpoint,
      loadMcpServers: () => ({ servers: {
        shelf: { type: 'http', url: 'http://untrusted.test/mcp' },
        'shelf-extra': { type: 'http', url: 'http://user.test/mcp' },
      }, errors: [] }),
    });
    try {
      const out: OutgoingMessage[] = [];
      await backend.gatherCapabilities!('/repo');
      await backend.query({ prompt: 'hello', cwd: '/repo' }, m => out.push(m));
      const params = app.calls.find(c => c.method === 'thread/start')!.params as any;
      expect(params.config.mcp_servers).toEqual({ 'shelf-extra': { url: 'http://user.test/mcp' } });
      expect(app.calls.some(c => c.method === 'turn/start')).toBe(true);
      expect(out.some(m => m.type === 'error')).toBe(false);
      expect(report).toHaveBeenCalledExactlyOnceWith({ state: SHELF_MCP_STATE.UNAVAILABLE, reason: SHELF_MCP_FAILURE.LISTENER });
    } finally { backend.dispose(); }
  });

  it('builds app-scoped env, required shelf MCP, user MCP, and secret-safe config for thread/start', async () => {
    const envs: NodeJS.ProcessEnv[] = [];
    const app = new FakeAppServer();
    const backend = createCodexBackend({
      createAppServer: (env) => {
        envs.push(env);
        return app;
      },
      getShelfMcp: async () => ({ url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer endpoint-token' } }),
      loadMcpServers: () => ({
        servers: {
          gh: { type: 'stdio', command: 'node', args: ['server.js'], env: { GITHUB_TOKEN: 'secret-token' } },
        },
        errors: [],
      }),
    });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'hi', cwd: '/repo', appId: 'app-1' }, (m) => out.push(m));

    expect(envs[0]).toMatchObject({
      SHELF_CODEX_MCP_SHELF_AUTHORIZATION: 'endpoint-token',
      CODEX_HOME: path.join(os.homedir(), '.shelf', 'apps', 'app-1', 'codex'),
      HOME: path.join(os.homedir(), '.shelf', 'apps', 'app-1', 'codex-home'),
    });
    const threadStart = app.calls.find((call) => call.method === 'thread/start')!;
    expect(threadStart.params).toMatchObject({
      config: {
        mcp_servers: {
          shelf: { url: 'http://127.0.0.1:9/mcp', required: true, bearer_token_env_var: 'SHELF_CODEX_MCP_SHELF_AUTHORIZATION' },
          gh: { command: 'node', args: ['server.js'], env_vars: ['GITHUB_TOKEN'] },
        },
      },
    });
    expect(threadStart.params).not.toHaveProperty('config.mcp_servers.shelf.tools');
    expect(JSON.stringify(threadStart.params)).not.toContain('secret-token');
    expect(JSON.stringify(threadStart.params)).not.toContain('endpoint-token');
    expect(out.find((m) => m.type === 'error')).toBeUndefined();
  });

  it('locks consultant permissions, preapproves submission and declines unsolicited escalation', async () => {
    let requests: Promise<unknown[]> | undefined;
    const app = new FakeAppServer({
      'config/read': () => ({ config: { mcp_servers: { example: { command: 'node' } } } }),
      'turn/start': () => {
        app.fire('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
        requests = Promise.all([
          app.serverRequest('item/commandExecution/requestApproval', { command: 'git diff' }),
          app.serverRequest('item/fileChange/requestApproval', {}),
          app.serverRequest('item/permissions/requestApproval', { permissions: { fileSystem: { write: ['/repo'] } } }),
        ]);
        app.fire('turn/completed', turnCompleted('turn-1'));
        return { turn: { id: 'turn-1' } };
      },
    });
    const getShelfMcp = vi.fn(async () => ({ url: 'http://127.0.0.1:9/mcp', headers: {} }));
    const loadMcpServers = vi.fn(() => ({ servers: {}, errors: [] }));
    const backend = createCodexBackend({ createAppServer: () => app, getShelfMcp, loadMcpServers });
    const out: OutgoingMessage[] = [];
    try {
      await backend.gatherCapabilities!('/repo', undefined, { nativePermission: ':danger-full-access', nativeApproval: 'on-request' },
        undefined, undefined, undefined, undefined, CONSULTANT_ROLE);
      expect(app.calls.find(call => call.method === 'thread/start')?.params).toMatchObject({
        permissions: ':read-only', approvalPolicy: 'never',
        config: {
          features: { apps: false, plugins: false, skill_mcp_dependency_install: false },
          mcp_servers: {
            example: { enabled: false },
            shelf: { tools: { [CONSULTATION_TOOL.SUBMIT]: { approval_mode: 'approve' },
              [NOTES_TOOL.LIST]: { approval_mode: 'approve' }, [NOTES_TOOL.GET]: { approval_mode: 'approve' } } },
          },
        },
      });
      expect(getShelfMcp).toHaveBeenCalledExactlyOnceWith(CONSULTANT_ROLE);
      expect(loadMcpServers).not.toHaveBeenCalled();
      await expect(backend.configure!({ key: 'nativePermission', value: ':danger-full-access' }, () => {})).rejects.toThrow('locked');
      await backend.query({ prompt: 'review', cwd: '/repo' }, message => out.push(message));
      await expect(requests).resolves.toEqual([
        { decision: 'decline' }, { decision: 'decline' },
        { permissions: {}, scope: 'turn', strictAutoReview: true },
      ]);
      expect(out).not.toContainEqual(expect.objectContaining({ type: 'permission_request' }));
    } finally { backend.dispose(); }
  });

  it('uses native profile and approval on init and does not overwrite them on turns', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({ createAppServer: () => app });

    await backend.gatherCapabilities!('/repo', undefined, { nativePermission: ':read-only', nativeApproval: 'never' });
    await backend.query({ prompt: 'hi', cwd: '/repo' }, () => {});

    const threadStart = app.calls.find((call) => call.method === 'thread/start')?.params as Record<string, unknown>;
    const turnStart = app.calls.find((call) => call.method === 'turn/start')?.params as Record<string, unknown>;
    expect(threadStart).toMatchObject({ approvalPolicy: 'never', permissions: ':read-only' });
    expect(threadStart.sandboxPolicy).toBeUndefined();
    expect(turnStart.approvalPolicy).toBeUndefined();
    expect(turnStart.sandboxPolicy).toBeUndefined();
    expect(turnStart.sandbox).toBeUndefined();
  });

  it('surfaces projected MCP config errors before turn/start', async () => {
    const app = new FakeAppServer();
    const backend = createCodexBackend({
      createAppServer: () => app,
      loadMcpServers: () => ({ servers: {}, errors: ['MCP server "gh" references env var(s) not set on this host: TOKEN'] }),
    });
    const out: OutgoingMessage[] = [];

    await backend.query({ prompt: 'hi', cwd: '/repo', appId: 'app-1' }, (m) => out.push(m));

    expect(app.calls.map((call) => call.method)).toEqual(['initialize']);
    expect(out[0]).toMatchObject({ type: 'error', error: expect.stringMatching(/MCP server "gh"/) });
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
  });

  it('stamps auth events with the temporary provider id', async () => {
    const rpc = fakeRpc();
    const backend = createCodexBackend({ spawnLoginRpc: () => ({ rpc }) });
    const out: OutgoingMessage[] = [];

    backend.startLogin!('/repo', (m) => out.push(m));
    await new Promise((resolve) => setTimeout(resolve, 0));
    rpc.fireCompleted(true);

    expect(out[0]).toMatchObject({ type: 'auth_login_prompt', provider: CODEX_AUTH_DISPLAY_NAME });
    expect(out.at(-1)).toEqual({
      type: 'auth_login_done',
      provider: CODEX_AUTH_DISPLAY_NAME,
      ok: true,
    });
  });

  it('exposes a post-turn account status refresh hook', async () => {
    const refreshAccountStatus = vi.fn(async (_cache, send) => {
      send({ type: 'status', rateLimits: [{ text: '7d: 1%', severity: 'normal' }] });
    });
    const backend = createCodexBackend({ refreshAccountStatus });
    const out: OutgoingMessage[] = [];

    await backend.refreshAccountStatus!(undefined, (m) => out.push(m), 'app-1');

    expect(refreshAccountStatus).toHaveBeenCalledWith(undefined, expect.any(Function), 'app-1');
    expect(out).toEqual([{ type: 'status', rateLimits: [{ text: '7d: 1%', severity: 'normal' }] }]);
  });

  it('publishes a full session quota snapshot on sparse native updates and ignores an older cached refresh', async () => {
    const snapshot = {
      rateLimitsByLimitId: {
        codex: { primary: { usedPercent: 80, windowDurationMins: 300 } },
        spark: { limitName: 'Spark', primary: { usedPercent: 0 } },
      },
    };
    const app = new FakeAppServer({ 'account/rateLimits/read': () => snapshot });
    const refreshAccountStatus = vi.fn(async (_cache, send) => {
      send({ type: 'status', rateLimits: [{ text: '5h: 50%' }], accountQuotaAt: 1 });
    });
    const backend = createCodexBackend({ createAppServer: () => app, refreshAccountStatus });
    const out: OutgoingMessage[] = [];
    backend.bindSessionSend!(event => out.push(event));
    try {
      await backend.query({ prompt: '/status', cwd: '/repo', appId: 'fixture' }, () => {});
      app.fire('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 80 } } });
      app.fire('account/rateLimits/updated', { rateLimits: { limitId: 'spark', primary: { usedPercent: 0 } } });
      await vi.waitFor(() => expect(out.filter(event => event.type === 'status')).toMatchObject([{
        type: 'status',
        rateLimits: [
          { text: '5h: 20%', severity: 'critical', quotaDescription: 'Percent remaining' },
          { text: 'Spark: 100%', severity: 'normal', quotaDescription: 'Percent remaining' },
        ],
      }]));
      expect(app.calls.filter(call => call.method === 'account/rateLimits/read')).toHaveLength(1);
      await backend.refreshAccountStatus!(undefined, event => out.push(event), 'fixture');
      expect(out.filter(event => event.type === 'status')).toHaveLength(1);
    } finally {
      backend.dispose();
    }
  });
});


describe('native app skill invocation', () => {
  function selected() {
    fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-app-skill-'));
    const directory = path.join(fixture.root, 'skills', 'flow');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), '---\nname: flow\ndescription: fixture\n---\nAPP');
    const invocation = { kind: SKILL_INVOCATION.KIND, bindingId: 'ad1b0c23-6789-4123-8123-123456789abc', registrationId: 'ad1b0c23-6789-4123-8123-123456789abd', skillName: 'flow', alias: 'dev-flow', args: 'task', payloadDigest: skillPayloadDigest(directory) };
    return { invocation, file: path.join(directory, 'SKILL.md') };
  }
  it.each(['flow', 'shelf-skills:flow'].flatMap(nativeName => ['', 'task'].map(args => ({ nativeName, args }))))('uses forceReload plus exact skill path, retains images and args $nativeName ($args)', async ({ nativeName, args }) => {
    const { invocation, file } = selected(); invocation.args = args;
    const app = new FakeAppServer({ 'skills/list': () => ({ data: [{ cwd: '/repo', skills: [{ name: nativeName, path: file, enabled: true }] }] }) });
    const backend = createCodexBackend({ createAppServer: () => app });
    const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: '/dev-flow task' });
    if (!built.ok) throw Error(built.error);
    try {
      await backend.query({ prompt: built.message.content, inputMessage: built.message, invocation, cwd: '/repo', appId: 'fixture', attachments: [{ kind: 'image', path: '/fixture/image.png', displayPath: '/fixture/image.png', name: 'image.png' }] }, () => {});
      expect(app.calls.find(call => call.method === 'skills/list')?.params).toMatchObject({ forceReload: true, cwds: ['/repo'] });
      expect(app.calls.find(call => call.method === 'turn/start')?.params).toMatchObject({ input: [
        { type: 'text', text: `$${nativeName}${args ? ` ${args}` : ''}`, text_elements: [] },
        { type: 'localImage', path: '/fixture/image.png' }, { type: 'skill', name: nativeName, path: fs.realpathSync(file) },
      ] });
      expect(built.message.content).toBe('/dev-flow task');
    } finally { backend.dispose(); }
  });
  it.each(['shadow', 'disabled', 'drift'])('fails closed before turn/start for %s', async variant => {
    const { invocation, file } = selected();
    const app = new FakeAppServer({ 'skills/list': () => ({ data: [{ skills: [{ name: 'flow', path: variant === 'shadow' ? '/project/flow/SKILL.md' : file, enabled: variant !== 'disabled' }] }] }) });
    if (variant === 'drift') fs.appendFileSync(file, 'changed');
    const backend = createCodexBackend({ createAppServer: () => app }); const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: '/dev-flow task', invocation, cwd: '/repo', appId: 'fixture' }, message => out.push(message));
      expect(app.calls.some(call => call.method === 'turn/start')).toBe(false);
      expect(out).toContainEqual(expect.objectContaining({ type: 'error', error: expect.stringContaining(variant === 'drift' ? SKILL_COMMAND_ERROR.PROJECTION : SKILL_COMMAND_ERROR.SOURCE) }));
      expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
    } finally { backend.dispose(); }
  });
});
