import { NOTES_TOOL } from '@shared/markdown-note';
import { CONSULTANT_ROLE, CONSULTATION_TOOL, type AgentSessionRole } from '@shared/agent-consultation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAntigravityBackend } from './index';
import { createMockAcpAgent, type MockAgentScript } from '../acp/mock-agent';
import { createAgentInputMessage, AGENT_INPUT_SOURCE } from '@shared/agent-input';
import { SKILL_INVOCATION } from '@shared/skill-invocation';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import { ANTIGRAVITY } from '@shared/antigravity';
import { ConfigControlRejectedError } from '@shared/agent-config-control';
import type { ModelCacheClient, OutgoingMessage } from '../types';
import { createModelCache } from '../../model-cache';
import type { AgentPrefs } from '@shared/types';
import { RequestError, type SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { antigravityEnv, antigravityArgs, antigravityRoot } from './runtime';
import * as runtime from './runtime';
import * as acpConnection from '../acp/connection';
import * as serverLogger from '../../server-logger';
import type { ShelfMcpEndpoint } from '@shared/shelf-mcp';
import type { EnvMap } from '@shared/project-env';
import { shelfPlacement, ShelfFileTypeMcp } from '@shared/shelf-paths';

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(fn => fn()); vi.unstubAllEnvs(); });
function fixture(script: MockAgentScript = {}, timeoutMs = 1000, child?: ChildProcess, getShelfMcp?: () => Promise<ShelfMcpEndpoint | null>, projectEnv?: EnvMap) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-unit-'));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const auth = vi.fn(script.onAuthenticate);
  const start = vi.fn(script.onNewSession);
  const prompt = vi.fn(script.onPrompt);
  const backend = createAntigravityBackend({ root: () => root, timeoutMs, getShelfMcp, projectEnv,
    openAgent: () => ({ child, target: createMockAcpAgent({ authMethods: [{ id: ANTIGRAVITY.authMethod, name: 'Personal' }],
      ...script, onAuthenticate: auth, onNewSession: start, onPrompt: prompt }) }) });
  cleanup.push(() => backend.dispose());
  const messages: OutgoingMessage[] = [];
  const send = (m: OutgoingMessage) => messages.push(m);
  backend.bindSessionSend!(send);
  const caps = (intent?: AgentPrefs, appId = 'test-app', restoreId?: string, cache?: ModelCacheClient, role?: AgentSessionRole) => backend.gatherCapabilities!('/', undefined, intent, cache, appId,
    restoreId ? { sessionId: 'shelf-tab', provider: 'antigravity', updatedAt: 0, lastSdkSessionId: restoreId } : undefined, undefined, role);
  return { backend, messages, send, caps, auth, start, prompt, root };
}
async function login(f: ReturnType<typeof fixture>) {
  f.backend.startLogin!('/', f.send);
  await vi.waitFor(() => expect(f.messages).toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: true })));
}
function input(source: 'agent-view' | 'agent' = AGENT_INPUT_SOURCE.AGENT_VIEW) {
  const built = createAgentInputMessage({ content: 'hello', source: source === 'agent' ? { kind: source, agentViewId: 'worker', displayName: 'worker' } : { kind: source } });
  if (!built.ok) throw new Error(built.error);
  return { cwd: '/', appId: 'test-app', prompt: 'hello', inputMessage: built.message };
}
describe('Antigravity personal ACP adapter (protocol fixtures, no account)', () => {
  it.each([false, true])('refreshes on the live session with its original MCP options (resume rejected: %s)', async rejected => {
    const resume = vi.fn();
    const endpoint = vi.fn(async () => ({ url: 'http://127.0.0.1:8765/mcp', headers: { Authorization: 'Bearer test' } }));
    const f = fixture({
      agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } },
      sessionId: 'live-session',
      onResumeSession: resume,
      commandsOnResumeSession: [{ name: 'new-skill', description: 'New skill' }],
      ...(rejected ? { resumeSessionError: 'resume rejected' } : {}),
    }, 1000, undefined, endpoint);
    await f.caps();
    await expect(f.backend.reloadSkills!()).resolves.toEqual({ reloaded: false, ok: true });
    expect(resume).not.toHaveBeenCalled();
    await login(f);
    await f.caps();
    const messagesBefore = f.messages.length;
    await expect(f.backend.reloadSkills!()).resolves.toMatchObject({ reloaded: true, ok: !rejected });
    const [{ mcpServers }] = f.start.mock.calls[0] as [{ mcpServers: unknown }];
    expect(mcpServers).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'shelf' })]));
    expect(resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'live-session', mcpServers }));
    expect(endpoint).toHaveBeenCalledOnce();
    if (!rejected) {
      expect(f.messages.slice(messagesBefore)).toContainEqual(expect.objectContaining({
        type: 'capabilities', slashCommands: expect.arrayContaining([expect.objectContaining({ name: 'new-skill' })]),
      }));
    }
    await f.backend.query(input(), f.send);
    expect(f.prompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'live-session' }));
    expect(f.start).toHaveBeenCalledOnce();
    expect(f.auth).toHaveBeenCalledOnce();
  });
  it.each(['new', 'resume', 'unconfirmed', 'unsupported'] as const)('requires authenticated Auto mode confirmation before worker readiness (%s)', async scenario => {
    const setMode = vi.fn();
    const f = fixture({
      sessionId: 'saved',
      modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, ...(scenario === 'unsupported' ? [] : [{ id: 'auto', name: 'Auto' }])] },
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      onSetMode: setMode,
      updatesOnSetMode: scenario === 'unconfirmed' ? [] : [{ sessionUpdate: 'current_mode_update', currentModeId: 'auto' }],
    }, scenario === 'unconfirmed' ? 150 : 1000);
    const caps = () => f.caps({ nativeMode: 'plan' }, 'test-app', scenario === 'resume' ? 'saved' : undefined, undefined, AUTOPILOT_WORKER_ROLE);
    await expect(caps()).resolves.toMatchObject({ authRequired: true });
    expect(setMode).not.toHaveBeenCalled();
    await login(f);
    if (scenario === 'unsupported') {
      await expect(caps()).rejects.toThrow('Antigravity did not advertise ACP Auto mode for this worker');
      expect(setMode).not.toHaveBeenCalled();
      expect(f.prompt).not.toHaveBeenCalled();
      return;
    }
    if (scenario === 'unconfirmed') await expect(caps()).rejects.toThrow('native mode confirmation');
    else await expect(caps()).resolves.toMatchObject({ permissionControl: { mode: { currentValue: 'auto' } } });
    expect(setMode).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ modeId: 'auto' }));
    expect(f.prompt).not.toHaveBeenCalled();
  });

  it('reads only unexpired capabilities published by the selected authenticated session and model', async () => {
    let now = 0;
    const store = createModelCache({ ttlMs: 10, now: () => now });
    const cache: ModelCacheClient = {
      put: vi.fn((key, provider, value) => store.put(JSON.stringify([provider, key]), value)),
      get: vi.fn(async (key, provider) => {
        const value = store.get(JSON.stringify([provider, key]));
        return { hit: value !== undefined, value };
      }),
    };
    const configOptions: SessionConfigOption[] = [
      { id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] },
      { id: 'e', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
    ];
    const source = fixture({ configOptions });
    const other = fixture({ configOptions });
    const preview = (f: typeof source, model?: string) => f.backend.readCachedWorktreePrefs!(model, new AbortController().signal);
    const miss = { model: { state: 'unavailable' }, effort: { state: 'unavailable' } };
    await source.caps(undefined, 'test-app', undefined, cache);
    await expect(preview(source, 'a')).resolves.toMatchObject(miss);
    expect(cache.put).not.toHaveBeenCalled();
    await login(source);
    await source.caps(undefined, 'test-app', undefined, cache);
    await expect(preview(source, 'a')).resolves.toMatchObject({
      model: { state: 'available', options: [{ value: 'a' }, { value: 'b' }] },
      effort: { state: 'available', options: [{ value: 'low' }] },
    });
    await expect(preview(source, 'b')).resolves.toMatchObject({ model: { state: 'available' }, effort: { state: 'unavailable' } });
    await expect(preview(source)).resolves.toMatchObject({ model: { state: 'available' }, effort: { state: 'unavailable' } });
    await expect(preview(other, 'a')).resolves.toMatchObject(miss);
    expect(other.auth).not.toHaveBeenCalled();
    expect(other.start).not.toHaveBeenCalled();
    now = 10;
    await expect(preview(source, 'a')).resolves.toMatchObject(miss);
    await source.caps(undefined, 'test-app', undefined, cache);
    source.backend.dispose();
    await expect(preview(source, 'a')).resolves.toMatchObject(miss);
    expect(source.auth).toHaveBeenCalledTimes(1);
    expect(source.start).toHaveBeenCalledTimes(1);
  });

  it.each(['new', 'load', 'resume'] as const)('uses the current App projection for %s and rereads it on clear', async method => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-mcp-'));
    cleanup.push(() => fs.rmSync(home, { recursive: true, force: true }));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('AGY_MCP_TEST_VALUE', 'ambient');
    const projection = (appId: string) => path.join(home, shelfPlacement(ShelfFileTypeMcp, { appId }).rel);
    const write = (appId: string, config: Record<string, unknown>) => {
      const file = projection(appId);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(config));
    };
    const http = method !== 'load';
    const endpoint = { url: 'http://127.0.0.1:1234/mcp', headers: { Authorization: 'fixture' } };
    const getEndpoint = vi.fn(async () => endpoint);
    const load = vi.fn();
    const resume = vi.fn();
    const f = fixture({
      agentCapabilities: { loadSession: true, mcpCapabilities: { http }, sessionCapabilities: method === 'resume' ? { resume: {} } : {} },
      onLoadSession: load, onResumeSession: resume,
    }, 1000, undefined, getEndpoint, { AGY_MCP_TEST_VALUE: 'project' });
    write('other-app', { unrelated: { type: 'stdio', command: 'unrelated' } });
    write('test-app', {
      custom: { type: 'stdio', command: 'app-tool', env: { VALUE: '${AGY_MCP_TEST_VALUE}' } },
      remote: { type: 'http', url: 'http://127.0.0.1:5678/mcp', headers: { 'X-Project': '${AGY_MCP_TEST_VALUE}' } },
      shelf: { type: 'stdio', command: 'imposter' },
      malformed: { type: 'stdio' },
      unresolved: { type: 'stdio', command: 'missing', env: { VALUE: '${AGY_MCP_TEST_UNSET}' } },
    });
    await f.caps();
    expect(getEndpoint).not.toHaveBeenCalled();
    await login(f);
    await f.caps(undefined, 'test-app', method === 'new' ? undefined : 'old-session');
    const bridge = { name: 'shelf', type: 'http', url: endpoint.url, headers: [{ name: 'Authorization', value: 'fixture' }] };
    expect(method === 'new' ? f.start : method === 'load' ? load : resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mcpServers: [
        { name: 'custom', command: 'app-tool', args: [], env: [{ name: 'VALUE', value: 'project' }] },
        ...(http ? [
          { name: 'remote', type: 'http', url: 'http://127.0.0.1:5678/mcp', headers: [{ name: 'X-Project', value: 'project' }] },
          bridge,
        ] : []),
      ],
    }));
    expect(getEndpoint).toHaveBeenCalledTimes(http ? 1 : 0);
    write('test-app', { replacement: { type: 'stdio', command: 'replacement-tool' } });
    await f.backend.query({ ...input(), prompt: '/clear' }, f.send);
    expect(f.start).toHaveBeenLastCalledWith(expect.objectContaining({
      mcpServers: [{ name: 'replacement', command: 'replacement-tool', args: [], env: [] }, ...(http ? [bridge] : [])],
    }));
  });

  it.each([false, true])('clears the restore ID even if replacement creation fails (%s)', async fails => {
    const load = vi.fn();
    let attempts = 0;
    const f = fixture({
      onLoadSession: load,
      onNewSession: () => { if (++attempts === 1 && fails) throw new Error('fixture replacement failed'); },
      commandsOnNewSession: [{ name: 'clear', description: 'Native duplicate' }],
    });
    await f.caps();
    await login(f);
    await f.caps(undefined, 'test-app', 'old-session');
    const previous = { ...input(), resume: 'old-session' };
    f.messages.length = 0;
    await f.backend.query({ ...previous, prompt: '/clear' }, f.send);
    expect(f.messages[0]).toEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
    expect(f.messages).toContainEqual({ type: 'status', contextUsage: null });
    expect(f.prompt).not.toHaveBeenCalled();
    const notice = expect.objectContaining({ type: 'message', msgType: 'system', content: 'Antigravity context cleared.' });
    if (fails) {
      expect(f.messages).not.toContainEqual(notice);
      expect(f.messages).toContainEqual({ type: 'error', error: 'Antigravity could not create an ACP session: Internal error' });
      expect(f.messages.filter(message => message.type === 'context_patch')).toHaveLength(1);
    } else {
      expect(f.messages).toContainEqual(notice);
    }
    await f.backend.query(previous, f.send);
    expect(load).toHaveBeenCalledTimes(1);
    expect(f.auth).toHaveBeenCalledTimes(1);
    expect(f.start).toHaveBeenCalledTimes(fails ? 2 : 1);
    expect(f.prompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: expect.not.stringMatching(/^old-session$/) }));
    const caps = await f.caps();
    expect(caps?.slashCommands?.filter(command => command.name === 'clear')).toHaveLength(1);
  });

  it('dispatches slash arguments and delegated clear as ordinary input', async () => {
    const f = fixture();
    await f.caps();
    await login(f);
    await f.backend.query({ ...input(), prompt: '/clear explain this' }, f.send);
    await f.backend.query({ ...input(AGENT_INPUT_SOURCE.AGENT), prompt: '/clear' }, f.send);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.prompt).toHaveBeenCalledTimes(2);
  });

  it('does not save a replacement that failed to confirm preferences', async () => {
    const option = (currentValue: string): SessionConfigOption => ({ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue, options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] });
    const setter = vi.fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => { throw new Error('replacement rejected model'); });
    const f = fixture({ configOptions: [option('a')], configOptionsOnSetConfigOption: [option('b')], onSetConfigOption: setter });
    await f.caps({ model: 'b' });
    await login(f);
    await f.caps();
    f.messages.length = 0;
    await f.backend.query({ ...input(), prompt: '/clear' }, f.send);
    expect(f.messages.filter(message => message.type === 'context_patch')).toEqual([{ type: 'context_patch', patch: { lastSdkSessionId: null } }]);
    expect(f.messages.some(message => message.type === 'error')).toBe(true);
    expect(f.messages.some(message => message.type === 'message')).toBe(false);
    expect(f.prompt).not.toHaveBeenCalled();
    await f.backend.query(input(), f.send);
    expect(f.start).toHaveBeenCalledTimes(3);
    expect(setter).toHaveBeenCalledTimes(3);
    expect(f.prompt).toHaveBeenCalledTimes(1);
  });

  it.each(['new', 'resume', 'load'])('passes the View endpoint on session/%s only after login', async operation => {
    const receive = vi.fn();
    const getShelfMcp = vi.fn(async () => ({ url: 'http://127.0.0.1:1234/mcp', headers: { Authorization: 'Bearer fixture' } }));
    const f = fixture({
      agentCapabilities: { mcpCapabilities: { http: true }, loadSession: true,
        ...(operation === 'resume' ? { sessionCapabilities: { resume: {} } } : {}) },
      ...(operation === 'new' ? { onNewSession: receive } : operation === 'resume'
        ? { onResumeSession: receive } : { onLoadSession: receive }),
    }, 1000, undefined, getShelfMcp);
    const restore = operation === 'new' ? undefined : 'saved';
    await f.caps(undefined, 'test-app', restore);
    expect(getShelfMcp).not.toHaveBeenCalled();
    await login(f);
    await f.caps(undefined, 'test-app', restore);
    expect(receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mcpServers: [{ type: 'http', name: 'shelf', url: 'http://127.0.0.1:1234/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer fixture' }] }],
      ...(restore ? { sessionId: restore } : {}),
    }));
    expect(getShelfMcp).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('keeps personal sessions available without a Shelf endpoint (HTTP support: %s)', async http => {
    const getShelfMcp = vi.fn(async () => null);
    const f = fixture({ agentCapabilities: { mcpCapabilities: { http } } }, 1000, undefined, getShelfMcp);
    await f.caps(); await login(f);
    await expect(f.caps()).resolves.toMatchObject({ authRequired: false });
    expect(f.start).toHaveBeenCalledWith(expect.objectContaining({ mcpServers: [] }));
    expect(getShelfMcp).toHaveBeenCalledTimes(http ? 1 : 0);
  });
  it('relays a native command published after initial capability collection', async () => {
    const f = fixture({ updatesAfterPrompt: [{ sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'native-skill', description: 'Native skill' }] }] });
    await f.caps(); await login(f);
    expect((await f.caps()).slashCommands.map(command => command.name)).toEqual(['clear']);
    await f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.messages).toContainEqual(expect.objectContaining({
      type: 'capabilities', slashCommands: expect.arrayContaining([{ name: 'native-skill', description: 'Native skill' }]), confirmedPrefs: {},
    })));
  });
  it('exposes authoritative controls after login before any prompt and shares concurrent initialization', async () => {
    const f = fixture({ configOptions: [{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }] });
    await f.caps(); await login(f); f.backend.reconnect!();
    const caps = await Promise.all([f.caps(), f.caps()]);
    expect(caps.map(c => c.currentModel)).toEqual(['a', 'a']);
    expect(f.auth).toHaveBeenCalledTimes(1);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it('surfaces a failed session creation and retries on the same personal connection', async () => {
    const f = fixture({ onNewSession: vi.fn().mockImplementationOnce(() => { throw new Error('fixture session unavailable'); }) });
    await f.caps(); await login(f);
    await expect(f.caps()).rejects.toThrow('Antigravity could not create an ACP session: Internal error');
    expect(f.messages.some(m => m.type === 'context_patch')).toBe(false);
    await expect(f.caps()).resolves.toMatchObject({ authRequired: false });
    expect(f.auth).toHaveBeenCalledTimes(1);
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(f.prompt).not.toHaveBeenCalled();
  });
  it.each(['new', 'resume', 'load', 'reconnect'])('confirms saved model/effort/mode before first prompt (%s)', async scenario => {
    const order: string[] = [];
    const configOptions: SessionConfigOption[] = [
      { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'chosen', name: 'Chosen' }] },
      { id: 'effort', category: 'thought_level', name: 'Effort', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
    ];
    const f = fixture({ sessionId: 'saved', agentCapabilities: scenario === 'load' ? { loadSession: true } : { sessionCapabilities: { resume: {} } }, configOptions, modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
      onSetConfigOption: params => {
        const p = params as { configId: string; value: string }; order.push(p.configId);
        const option = configOptions.find(o => o.id === p.configId)!;
        if (option.type === 'select') option.currentValue = p.value;
        const effort = configOptions[1];
        if (p.configId === 'model' && effort.type === 'select') effort.options = [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }];
      },
      onSetMode: () => { order.push('mode'); }, updatesOnSetMode: [{ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }],
      onPrompt: () => { order.push('prompt'); } });
    await f.caps({ model: 'chosen', effort: 'high', nativeMode: 'plan' }); await login(f);
    if (scenario === 'reconnect') { f.backend.dispose(); await f.caps({ model: 'chosen', effort: 'high', nativeMode: 'plan' }); }
    await f.backend.query({ ...input(), ...(scenario !== 'new' ? { resume: 'saved' } : {}) }, f.send);
    expect(order).toEqual(['model', 'effort', 'mode', 'prompt']);
  });
  it.each([true, false])('configure validates effort against the confirmed target model (supported=%s)', async supported => {
    const options: SessionConfigOption[] = [
      { id: 'm', category: 'model', name: 'Model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] },
      { id: 'e', category: 'thought_level', name: 'Effort', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] },
    ];
    const order: string[] = [];
    const f = fixture({ configOptions: options, onSetConfigOption: params => {
      const p = params as { configId: string; value: string }; order.push(p.configId);
      const option = options.find(o => o.id === p.configId)!;
      if (option.type === 'select') option.currentValue = p.value;
      if (p.configId === 'm' && supported && options[1].type === 'select') options[1].options = [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }];
    } });
    await f.caps({ model: 'a', effort: 'high' }); await login(f);
    await f.backend.query(input(), f.send); // A cannot honor high; no prompt.
    expect(f.prompt).not.toHaveBeenCalled();
    f.messages.length = 0;
    const configure = f.backend.configure!({ key: 'model', value: 'b' }, f.send);
    if (supported) {
      await configure;
      expect(order).toEqual(['m', 'e']);
      await f.backend.query(input(), f.send);
      expect(f.prompt).toHaveBeenCalledTimes(1);
    } else {
      await expect(configure).rejects.toMatchObject({ name: 'AgentInitializationError' });
      expect(order).toEqual(['m']);
      expect(f.messages).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
      expect(f.prompt).not.toHaveBeenCalled();
    }
  });
  it.each([{ model: 'missing' }, { nativePermission: 'unsafe' }])('blocks unsupported saved preferences %j', async prefs => {
    const f = fixture(); await f.caps(prefs); await login(f);
    await f.backend.query(input(), f.send);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.messages).toContainEqual(expect.objectContaining({ type: 'error', error: expect.stringContaining('preference') }));
    expect(f.messages).toContainEqual(expect.objectContaining({ type: 'capabilities', confirmedPrefs: {} }));
    await expect(f.caps()).rejects.toMatchObject({ recovery: { kind: 'clear_saved_pref' } });
  });
  it('does not authenticate before pending initialize settles and cancellation invalidates the continuation', async () => {
    let release!: () => void;
    const initialize = vi.fn(() => new Promise<void>(r => { release = r; }));
    const f = fixture({ onInitialize: initialize });
    const caps = f.caps().catch(() => undefined);
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce());
    f.backend.startLogin!('/', f.send);
    await new Promise(r => setTimeout(r, 20));
    const calledBeforeInitialize = f.auth.mock.calls.length;
    f.backend.cancelLogin!(); release(); await caps;
    expect(calledBeforeInitialize).toBe(0);
    expect(f.auth).not.toHaveBeenCalled();
  });
  it('old initialize cleanup cannot close a replacement connection', async () => {
    let release!: () => void;
    const initialize = vi.fn().mockImplementationOnce(() => new Promise<void>(r => { release = r; })).mockResolvedValue(undefined);
    const f = fixture({ onInitialize: initialize });
    const old = f.caps().catch(() => undefined);
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce());
    f.backend.dispose();
    const replacement = f.caps(); release(); await old;
    await expect(replacement).resolves.toMatchObject({ authRequired: true });
    await login(f);
    expect(await f.caps()).toMatchObject({ authRequired: false });
  });
  it('rejects app identity changes instead of reusing another profile', async () => {
    const f = fixture(); await f.caps();
    await expect(f.caps(undefined, 'other-app')).rejects.toThrow('app identity');
  });
  it('rejects end_turn as cancellation confirmation', async () => {
    const load = vi.fn();
    const f = fixture({ waitForCancelOnPrompt: true, stopReason: 'end_turn', onLoadSession: load });
    await f.caps(); await login(f); const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await expect(f.backend.stop()).rejects.toThrow('expected cancelled'); await query;
    await expect(f.backend.configure!({ key: 'nativeMode', value: 'plan' }, f.send)).rejects.toThrow('not ready for configuration');
    expect(load).not.toHaveBeenCalled();
  });
  it.each(['auth', 'transport', 'restore'])('rejects post-stop configuration before any setter when %s fails', async failure => {
    const load = vi.fn();
    const setMode = vi.fn();
    const f = fixture({ waitForCancelOnPrompt: true, stopReason: 'cancelled', onLoadSession: load, onSetMode: setMode });
    await f.caps();
    await login(f);
    const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await f.backend.stop();
    await query;
    const fail = () => { throw new Error('fixture unavailable'); };
    if (failure === 'auth') f.auth.mockImplementationOnce(() => { throw RequestError.authRequired(); });
    else if (failure === 'transport') f.auth.mockImplementationOnce(fail);
    else load.mockImplementationOnce(fail);
    f.messages.length = 0;
    await expect(f.backend.configure!({ key: 'nativeMode', value: 'plan' }, f.send))
      .rejects.toMatchObject({
        constructor: ConfigControlRejectedError,
        message: expect.stringContaining(failure === 'auth' ? 'personal Google sign-in' : 'Could not restore'),
      });
    expect(f.auth).toHaveBeenLastCalledWith({ methodId: ANTIGRAVITY.authMethod });
    expect(load).toHaveBeenCalledTimes(failure === 'restore' ? 1 : 0);
    expect(setMode).not.toHaveBeenCalled();
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.prompt).toHaveBeenCalledTimes(1);
    expect(f.messages.some(m => m.type === 'auth_required')).toBe(failure === 'auth');
    expect(f.messages.some(m => m.type === 'capabilities')).toBe(false);
  });
  it('ignores an in-flight post-stop restore after the session is reset', async () => {
    const load = vi.fn();
    const setMode = vi.fn();
    let release!: () => void;
    const getShelfMcp = vi.fn<() => Promise<ShelfMcpEndpoint | null>>().mockResolvedValueOnce(null)
      .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(null); }));
    const f = fixture({ agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
      waitForCancelOnPrompt: true, stopReason: 'cancelled', onLoadSession: load, onSetMode: setMode }, 1000, undefined, getShelfMcp);
    await f.caps();
    await login(f);
    const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await f.backend.stop();
    await query;
    f.messages.length = 0;
    const configure = f.backend.configure!({ key: 'nativeMode', value: 'plan' }, f.send);
    await vi.waitFor(() => expect(getShelfMcp).toHaveBeenCalledTimes(2));
    f.backend.resetSession!('shelf-tab');
    release();
    await expect(configure).rejects.toThrow('connection changed');
    expect(load).not.toHaveBeenCalled();
    expect(setMode).not.toHaveBeenCalled();
    expect(f.messages).toEqual([]);
  });
  it('rejects a setter response that does not confirm the requested model and never prompts', async () => {
    const f = fixture({ configOptions: [{ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }] });
    await f.caps({ model: 'b' }); await login(f); await f.backend.query(input(), f.send);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.messages).toContainEqual({ type: 'error', error: 'Antigravity did not confirm saved preference model=b' });
  });
  it('keeps an authoritative in-turn model change instead of replaying stale saved intent', async () => {
    const option = (currentValue: string): SessionConfigOption => ({ id: 'm', name: 'Model', category: 'model', type: 'select', currentValue, options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] });
    const setter = vi.fn();
    const f = fixture({ configOptions: [option('a')], onSetConfigOption: setter,
      updatesOnPrompt: [{ sessionUpdate: 'config_option_update', configOptions: [option('b')] }] });
    await f.caps({ model: 'a' }); await login(f);
    await f.backend.query(input(), f.send); await f.backend.query(input(), f.send);
    expect(setter).not.toHaveBeenCalled();
    expect(f.prompt).toHaveBeenCalledTimes(2);
  });
  it('requires a matching mode notification even when set_mode returns success', async () => {
    const f = fixture({ modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] } }, 100);
    await f.caps({ nativeMode: 'plan' }); await login(f); await f.backend.query(input(), f.send);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.messages).toContainEqual({ type: 'error', error: 'Antigravity native mode confirmation timed out' });
  });
  it('disposed session creation cannot restore session state or emit a prompt', async () => {
    let release!: () => void;
    const f = fixture({ onNewSession: () => new Promise<void>(resolve => { release = resolve; }) });
    await f.caps(); await login(f); const probe = f.caps().catch(error => error);
    await vi.waitFor(() => expect(f.start).toHaveBeenCalled());
    f.backend.dispose(); release();
    expect(await probe).toBeInstanceOf(Error);
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.messages.some(m => m.type === 'context_patch')).toBe(false);
    f.start.mockImplementation(() => {});
    expect(await f.caps()).toMatchObject({ authRequired: false });
    expect(f.start).toHaveBeenCalledTimes(2);
  });
  it('a delayed old authenticate cannot authorize a replacement connection', async () => {
    let release!: () => void;
    const f = fixture({ onAuthenticate: () => new Promise<void>(resolve => { release = resolve; }) });
    await f.caps(); f.backend.startLogin!('/', f.send);
    await vi.waitFor(() => expect(f.auth).toHaveBeenCalled());
    f.backend.dispose(); await f.caps(); release();
    await new Promise(r => setTimeout(r, 20));
    expect(await f.caps()).toMatchObject({ authRequired: true });
    expect(fs.existsSync(path.join(f.root, 'personal-sign-in.json'))).toBe(false);
    expect(f.messages).not.toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: true }));
  });
  it('times out unconfirmed cancellation, fences late output and restores the same ID', async () => {
    let release!: () => void; const load = vi.fn();
    const f = fixture({ onPrompt: () => new Promise<void>(r => { release = r; }), onLoadSession: load,
      updatesOnPrompt: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late old turn' } }] }, 100);
    await f.caps(); await login(f); const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await expect(f.backend.stop()).rejects.toThrow('cancellation timed out'); await query;
    release(); f.prompt.mockImplementation(() => {});
    await f.backend.query(input(), f.send);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mock-session' }));
    // Only the replacement turn's output is accepted.
    expect(f.messages.filter(m => m.type === 'stream')).toHaveLength(1);
  });
  it('does not create a replacement conversation when restore is unavailable after stop', async () => {
    const f = fixture({ agentCapabilities: {}, waitForCancelOnPrompt: true, stopReason: 'cancelled' });
    await f.caps(); await login(f); const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await f.backend.stop(); await query;
    await f.backend.query(input(), f.send);
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.prompt).toHaveBeenCalledTimes(1);
    expect(f.messages).toContainEqual({ type: 'error', error: 'Antigravity cannot restore this conversation' });
  });
  it('initializes without authentication or session; denies prompts until explicit personal sign-in', async () => {
    const f = fixture();
    expect(await f.caps()).toMatchObject({ authRequired: true });
    expect(f.auth).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
    await f.backend.query(input(), f.send);
    expect(f.prompt).not.toHaveBeenCalled();
    await login(f);
    expect(f.auth).toHaveBeenCalledWith({ methodId: 'oauth-personal' });
    f.backend.reconnect!();
    expect(await f.caps()).toMatchObject({ authRequired: false });
    expect(f.auth).toHaveBeenCalledTimes(1);
    await f.backend.query(input(), f.send);
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.prompt).toHaveBeenCalledTimes(1);
  });
  it('delivers a delegated prompt after personal sign-in', async () => {
    const f = fixture(); await f.caps();
    await f.backend.query(input('agent'), f.send);
    expect(f.prompt).not.toHaveBeenCalled();
    await login(f);
    await f.backend.query(input('agent'), f.send);
    expect(f.prompt).toHaveBeenCalledTimes(1);
  });
  it('rejects a source-bound App Skill even when ACP advertises its name', async () => {
    const f = fixture({ updatesAfterPrompt: [{ sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'my-skill', description: 'Workspace skill with the same name' }] }] });
    await f.caps(); await login(f);
    await f.backend.query(input(), f.send);
    await vi.waitFor(async () => expect((await f.caps()).slashCommands).toContainEqual({
      name: 'my-skill', description: 'Workspace skill with the same name',
    }));
    expect((await f.caps()).appSkillCommands?.available).not.toBe(true);
    await f.backend.query({ ...input(), prompt: '/my-skill', invocation: {
      kind: SKILL_INVOCATION.KIND, bindingId: 'binding', registrationId: 'registration',
      skillName: 'my-skill', alias: 'my-skill', args: '', payloadDigest: 'digest',
    } }, f.send);
    expect(f.prompt).toHaveBeenCalledTimes(1);
    expect(f.messages).toContainEqual({ type: 'error', error: 'Antigravity ACP does not support source-bound App Skill invocations.' });
  });
  it('fails closed when personal auth is absent or fails, never tries another method', async () => {
    const absent = fixture({ authMethods: [{ id: 'gemini-api-key', name: 'API' }] });
    await expect(absent.caps()).rejects.toThrow('personal Google OAuth');
    const f = fixture({ onAuthenticate: () => { throw new Error('denied'); } });
    await f.caps(); f.backend.startLogin!('/', f.send);
    await vi.waitFor(() => expect(f.messages).toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: false })));
    await f.backend.query(input(), f.send);
    expect(f.start).not.toHaveBeenCalled(); expect(f.auth).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(f.root, 'personal-sign-in.json'))).toBe(false);
  });
  it('cancels login, ignores stale success and permits retry on a fresh connection', async () => {
    let resolve!: () => void;
    const f = fixture({ onAuthenticate: () => new Promise<void>(r => { resolve = r; }) });
    await f.caps(); f.backend.startLogin!('/', f.send);
    await vi.waitFor(() => expect(f.auth).toHaveBeenCalledTimes(1));
    f.backend.cancelLogin!(); resolve();
    await new Promise(r => setTimeout(r, 10));
    expect(f.messages).not.toContainEqual(expect.objectContaining({ type: 'auth_login_done', ok: true }));
    f.auth.mockImplementation(() => {}); await login(f);
    expect(f.auth).toHaveBeenCalledTimes(2);
  });
  it('reselects personal auth using the saved choice, and restores without creating a replacement session', async () => {
    const resume = vi.fn();
    const f = fixture({ agentCapabilities: { sessionCapabilities: { resume: {} } }, onResumeSession: resume });
    await f.caps(); await login(f); f.backend.dispose();
    expect(await f.caps(undefined, 'test-app', 'saved')).toMatchObject({ authRequired: false });
    expect(f.auth).toHaveBeenCalledTimes(2);
    expect(f.prompt).not.toHaveBeenCalled();
    await f.backend.query({ ...input(), resume: 'saved' }, f.send);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'saved' }));
    expect(f.start).not.toHaveBeenCalled();
  });
  it('reconnect retires an established session but restores its ID on the next prompt', async () => {
    const load = vi.fn(); const f = fixture({ onLoadSession: load });
    await f.caps(); await login(f); await f.backend.query(input(), f.send);
    f.backend.reconnect!(); await f.caps(); await f.backend.query(input(), f.send);
    expect(f.auth).toHaveBeenCalledTimes(2);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mock-session' }));
  });
  it.each(['capabilities', 'query'])('an immediate %s after child exit cannot inherit stale authentication or session state', async operation => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true), exitCode: null, signalCode: null }) as unknown as ChildProcess;
    const load = vi.fn(); const f = fixture({ onLoadSession: load }, 1000, child);
    await f.caps(); await login(f); await f.backend.query(input(), f.send);
    child.emit('exit', 0);
    if (operation === 'capabilities') await f.caps();
    else await f.backend.query(input(), f.send);
    expect(f.auth).toHaveBeenCalledTimes(2);
    if (operation === 'capabilities') await f.backend.query(input(), f.send);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mock-session' }));
  });
  it.each([
    { kind: 'read', name: 'read_file', allowed: true },
    { kind: 'search', name: 'grep_search', allowed: true },
    { kind: 'other', name: `mcp_shelf_${CONSULTATION_TOOL.SUBMIT}`, allowed: true },
    { kind: 'other', name: `mcp__shelf__${NOTES_TOOL.LIST}`, allowed: true },
    { kind: undefined, name: `mcp_shelf_${NOTES_TOOL.GET}`, allowed: true },
    { kind: 'execute', name: NOTES_TOOL.LIST, allowed: false },
    { kind: 'read', name: `mcp__shelf__${NOTES_TOOL.UPDATE}`, allowed: false },
    { kind: 'read', name: NOTES_TOOL.CREATE, allowed: false },
    { kind: 'read', name: `mcp__external__${NOTES_TOOL.GET}`, allowed: false },
    { kind: 'edit', name: 'write_file', allowed: false },
    { kind: 'delete', name: 'delete_file', allowed: false },
    { kind: 'move', name: 'move_file', allowed: false },
    { kind: 'execute', name: 'git diff', allowed: false },
    { kind: 'switch_mode', name: 'switch_mode', allowed: false },
    { kind: 'other', name: CONSULTATION_TOOL.CONSULT, allowed: false },
  ] as const)('decides $name without prompting in a consultant session', async ({ kind, name, allowed }) => {
    const outcome = vi.fn();
    const endpoint = vi.fn(async () => ({ url: 'http://127.0.0.1:8765/mcp', headers: {} }));
    const f = fixture({
      agentCapabilities: { mcpCapabilities: { http: true } },
      modes: { currentModeId: 'auto', availableModes: [{ id: 'auto', name: 'Auto' }, { id: 'plan', name: 'Plan' }] },
      updatesOnSetMode: [{ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }],
      requestPermissionOnPrompt: { toolCallId: 'consult-tool', name, kind, options: [
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' },
      ] },
      onPermissionOutcome: outcome,
    }, 1000, undefined, endpoint);
    await f.caps({ nativeMode: 'auto' }, 'test-app', undefined, undefined, CONSULTANT_ROLE);
    await login(f);
    expect((await f.caps({}, 'test-app', undefined, undefined, CONSULTANT_ROLE)).permissionControl).toMatchObject({
      mode: { currentValue: 'plan' },
    });
    await f.backend.query(input(), f.send);
    expect(endpoint).toHaveBeenCalledExactlyOnceWith(CONSULTANT_ROLE);
    expect(outcome).toHaveBeenCalledExactlyOnceWith({ outcome: 'selected', optionId: allowed ? 'yes' : 'no' });
    expect(f.messages).not.toContainEqual(expect.objectContaining({ type: 'permission_request' }));
  });

  it.each([true, false])('bridges tool approval allow=%s', async allow => {
    const outcome = vi.fn();
    const f = fixture({ requestPermissionOnPrompt: { toolCallId: 'tool', title: 'Read', options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ] }, onPermissionOutcome: outcome });
    await f.caps(); await login(f);
    await f.backend.query(input(), m => { f.send(m); if (m.type === 'permission_request') f.backend.resolvePermission!('tool', allow); });
    expect(outcome).toHaveBeenCalledWith({ outcome: 'selected', optionId: allow ? 'yes' : 'no' });
  });
  it.each(['view', 'worker', 'no-once', 'stale-session', 'stopping'] as const)(
    'uses the current native Auto mode and exact one-time grant (%s)', async scenario => {
      const log = vi.spyOn(serverLogger, 'serverLog').mockImplementation(() => {});
      cleanup.push(() => log.mockRestore());
      const outcome = vi.fn();
      const secret = 'SECRET-fixture-text';
      const f = fixture({
        modes: { currentModeId: 'auto', availableModes: [{ id: 'auto', name: 'Auto' }] },
        waitForCancelOnPrompt: scenario === 'stopping',
        stopReason: scenario === 'stopping' ? 'cancelled' : 'end_turn',
        requestPermissionOnPrompt: {
          toolCallId: secret, title: secret, name: 'run_command', kind: 'execute',
          rawInput: { CommandLine: secret, BypassSandbox: true, ServerName: secret, Arguments: [secret] },
          rawOutput: secret, _meta: { private: secret },
          ...(scenario === 'stale-session' ? { sessionId: 'expired' } : {}),
          options: [
            { optionId: secret, name: secret, kind: 'allow_always' },
            ...(scenario === 'no-once' ? [] : [{ optionId: 'once', name: secret, kind: 'allow_once' as const }]),
            { optionId: 'deny', name: secret, kind: 'reject_once' },
          ],
        },
        onPermissionOutcome: outcome,
      });
      const worker = scenario === 'worker';
      await f.caps(undefined, 'test-app', undefined, undefined, worker ? AUTOPILOT_WORKER_ROLE : undefined);
      await login(f);
      const query = f.backend.query(input(worker ? AGENT_INPUT_SOURCE.AGENT : AGENT_INPUT_SOURCE.AGENT_VIEW), message => {
        f.send(message);
        if (message.type === 'permission_request') f.backend.resolvePermission!(message.toolUseId, false);
      });
      if (scenario === 'stopping') {
        await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
        await f.backend.stop();
      }
      await query;
      const cancelled = scenario === 'stale-session' || scenario === 'stopping';
      expect(outcome).toHaveBeenCalledExactlyOnceWith(cancelled ? { outcome: 'cancelled' }
        : { outcome: 'selected', optionId: scenario === 'no-once' ? 'deny' : 'once' });
      expect(f.messages.filter(message => message.type === 'permission_request')).toHaveLength(scenario === 'no-once' ? 1 : 0);
      const records = log.mock.calls.filter(call => call[2] === 'permission_decision');
      expect(records).toHaveLength(1);
      expect(records[0]).toEqual(['info', 'antigravity', 'permission_decision', {
        decision: cancelled ? 'cancelled' : scenario === 'no-once' ? 'ui' : 'auto_allow',
        reason: scenario === 'stale-session' ? 'inactive_session' : scenario === 'stopping' ? 'inactive_turn'
          : scenario === 'no-once' ? 'no_allow_once' : 'auto_mode',
        mode: 'auto', kind: 'execute', tool: 'run_command',
        fields: { rawInput: 'object', rawOutput: 'string', metadata: 'object', commandLine: 'string',
          bypassSandbox: 'boolean', serverName: 'string', toolName: 'absent', arguments: 'array' },
      }]);
      expect(JSON.stringify(records)).not.toContain(secret);
    });
  it('settles a running prompt on cancel', async () => {
    const cancel = vi.fn(); const f = fixture({ waitForCancelOnPrompt: true, stopReason: 'cancelled', onCancel: cancel });
    await f.caps(); await login(f);
    const query = f.backend.query(input(), f.send);
    await vi.waitFor(() => expect(f.prompt).toHaveBeenCalled());
    await f.backend.stop(); await query;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(f.messages.at(-1)).toEqual({ type: 'status', state: 'idle' });
    expect(f.backend.canHibernate!()).toBe(false);
    await f.backend.ensureConversation!();
    expect(f.backend.canHibernate!()).toBe(true);
    expect(f.prompt).toHaveBeenCalledTimes(1);
  });
  it('rejects modified profile configuration before opening ACP', async () => {
    const f = fixture(); await f.caps(); f.backend.dispose();
    fs.writeFileSync(path.join(f.root, 'gemini/shelf/settings.json'), JSON.stringify({ auth: { type: 'gemini-api-key' } }));
    await expect(f.caps()).rejects.toThrow('personal Google OAuth only');
  });
});
describe('Antigravity runtime boundary', () => {
  it('uses the scoped environment at the pinned ACP spawn', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-spawn-'));
    const resolveBinary = vi.spyOn(runtime, 'resolveAntigravityBinary').mockReturnValue('/pinned/agy');
    const spawn = vi.spyOn(acpConnection, 'spawnAgentStdio').mockImplementation(() => { throw new Error('fixture stopped at spawn'); });
    const backend = createAntigravityBackend({ root: () => root, projectEnv: { PROJECT_MARKER: 'fixture', AGY_ADC_AUTH: 'true' } });
    cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }), () => resolveBinary.mockRestore(),
      () => spawn.mockRestore(), () => backend.dispose());
    await expect(backend.gatherCapabilities!('/workspace', undefined, undefined, undefined, 'test-app'))
      .rejects.toThrow('fixture stopped at spawn');
    expect(spawn).toHaveBeenCalledExactlyOnceWith('/pinned/agy', antigravityArgs(root), {
      cwd: '/workspace', env: { ...antigravityEnv(process.env), PROJECT_MARKER: 'fixture' },
    });
  });

  it('merges only the owning project env while protecting personal sign-in and Shelf state', () => {
    const host = { HOME: '/user', PATH: '/bin', LANG: 'en_US', PROJECT_ONLY: 'ambient', HOST_ONLY: 'ambient' };
    const project = {
      PROJECT_ONLY: 'first', EMPTY: '', PATH: '/project/bin', LANG: 'zh_TW', HOME: '/other',
      GEMINI_API_KEY: 'fixture', GOOGLE_API_KEY: 'fixture', AGY_ADC_AUTH: 'true',
      GOOGLE_APPLICATION_CREDENTIALS: '/fixture', GOOGLE_CLOUD_QUOTA_PROJECT: 'fixture',
      GOOGLE_GEMINI_BASE_URL: 'https://example.invalid', GEMINI_CLI_HOME: '/other',
      XDG_CONFIG_HOME: '/other', DYLD_INSERT_LIBRARIES: '/fixture',
      SHELF_TEST_MODE: '1', ELECTRON_RUN_AS_NODE: '0', BROWSER: '/fixture',
    };
    expect(antigravityEnv(host, project)).toEqual({
      HOME: '/user', PATH: '/project/bin:/bin', LANG: 'zh_TW', PROJECT_ONLY: 'first', EMPTY: '', AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    });
    expect(antigravityEnv(host, { PROJECT_ONLY: 'second' })).toEqual({
      HOME: '/user', PATH: '/bin', LANG: 'en_US', PROJECT_ONLY: 'second', AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    });
    expect(antigravityEnv(host)).toEqual({ HOME: '/user', PATH: '/bin', LANG: 'en_US', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  });
  it('drops ambient auth overrides without reading credential stores', () => {
    expect(antigravityEnv({ HOME: '/user', PATH: '/bin', GEMINI_API_KEY: 'secret', AGY_ADC_AUTH: 'true', GOOGLE_APPLICATION_CREDENTIALS: '/key', NODE_OPTIONS: '--require evil' })).toEqual({
      HOME: '/user', PATH: '/bin', AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    });
    expect(antigravityArgs('/owned')).toContain('/owned/gemini');
    expect(antigravityArgs('/owned')).toContain('--process-per-session');
    expect(antigravityRoot('app', '/user')).toBe('/user/.shelf/apps/app/antigravity');
    expect(() => antigravityRoot('../escape')).toThrow();
  });

  it('disables the CLI self-updater so it cannot replace the pinned runtime', () => {
    const overrides = { AGY_CLI_DISABLE_AUTO_UPDATE: 'false' };
    expect(antigravityEnv(overrides, overrides).AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true');
  });
});
