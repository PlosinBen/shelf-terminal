import { NOTES_TOOL } from '@shared/markdown-note';
import { CONSULTANT_ROLE, CONSULTATION_TOOL } from '@shared/agent-consultation';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import { describe, it, expect, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import * as serverLogger from '../../server-logger';
import * as os from 'node:os';
import * as path from 'node:path';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { SHELF_UPLOAD_DIR_REL } from '@shared/shelf-paths';
import type {
  PermissionOption,
  RequestPermissionResponse,
  SessionUpdate,
  SessionConfigOption,
  SessionModeState,
} from '@agentclientprotocol/sdk/unstable';
import { createMockAcpAgent } from '../acp/mock-agent';
import { COPILOT_AUTOPILOT_MODE_ID, COPILOT_PLAN_LOG_TAG, createCopilotBackend } from './index';
import { COPILOT_ACP_CANCELLATION_NOTICE } from './helpers';
import type { OutgoingMessage } from '../types';
import * as mcpConfig from '../mcp-config';
import { createShelfMcpLifecycle, ShelfMcpStartupError } from '../../shelf-mcp-lifecycle';
import { SHELF_MCP_FAILURE, SHELF_MCP_STATE } from '@shared/shelf-mcp';
import { FILE_TOOL_LOG_TAG } from '../file-tool-diagnostics';
import { COPILOT_COMPLETION_LOG_TAG } from './completion-diagnostics';

it('observes original ACP diff nulls and tool IDs before rendering normalization', async () => {
  const log = vi.spyOn(serverLogger, 'serverLog').mockImplementation(() => {});
  const mock = createMockAcpAgent({ updatesOnPrompt: [
    { sessionUpdate: 'tool_call', toolCallId: 'file-diag', title: 'private-title', kind: 'edit', status: 'completed',
      content: [{ type: 'diff', path: '/repo/new', oldText: null, newText: 'private-content' }] },
  ] });
  const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
  try {
    await backend.query({ prompt: 'private-prompt', cwd: '/repo' }, () => {});
    const trace = log.mock.calls.filter(call => call[1] === FILE_TOOL_LOG_TAG.COPILOT);
    expect(trace).toHaveLength(1);
    expect(trace[0][3]).toMatchObject({ sessionId: 'mock-session', toolCallId: 'file-diag', kind: 'edit',
      diffs: [{ paths: { path: '/repo/new' }, oldTextShape: 'null', newTextLength: 15 }] });
    expect(JSON.stringify(trace)).not.toContain('private-');
    expect(log).toHaveBeenCalledWith('debug', COPILOT_COMPLETION_LOG_TAG, 'ACP tool identity', expect.objectContaining({
      sessionId: 'mock-session', toolCallId: 'file-diag', titleLength: 13,
    }));
    expect(log).toHaveBeenCalledWith('debug', COPILOT_COMPLETION_LOG_TAG, 'gate observed tool', expect.objectContaining({
      toolCallId: 'file-diag', titleMatched: false, tracked: false, status: 'completed',
    }));
    expect(JSON.stringify(log.mock.calls.filter(call => call[1] === COPILOT_COMPLETION_LOG_TAG))).not.toContain('private-');
  } finally { backend.dispose(); log.mockRestore(); }
});

const COPILOT_AGENT_MODE_ID = 'https://agentclientprotocol.com/protocol/session-modes#agent';

it('keeps shell details after partial completion and removes only its confirmed success trailer', async () => {
  const mock = createMockAcpAgent({ updatesOnPrompt: [
    { sessionUpdate: 'tool_call', toolCallId: 'cmd', title: '建立目錄', kind: 'execute', rawInput: { command: 'mkdir test' } },
    { sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed',
      rawOutput: { content: '\n<shellId: 14 completed with exit code 0>', structuredContent: { shellId: '14' } } },
  ] });
  const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
  const out: OutgoingMessage[] = [];
  try {
    await backend.query({ prompt: 'test', cwd: '/repo' }, m => out.push(m));
    expect(out.filter(m => m.type === 'message').at(-1)).toMatchObject({ label: 'Command', subtitle: '建立目錄',
      details: 'mkdir test', body: { content: '' }, execution: { state: 'succeeded' } });
  } finally { backend.dispose(); }
});

it('traces incoming ACP plan metadata and outgoing snapshots without logging contents', async () => {
  const log = vi.spyOn(serverLogger, 'serverLog').mockImplementation(() => {});
  const mock = createMockAcpAgent({ updatesOnPrompt: [
    { sessionUpdate: 'plan', entries: [{ content: 'private-plan-content', status: 'in_progress', priority: 'medium' }] },
    { sessionUpdate: 'plan', entries: [] },
  ] });
  const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
  const out: OutgoingMessage[] = [];
  try {
    await backend.query({ prompt: 'private-prompt', cwd: '/repo' }, m => out.push(m));
    const trace = log.mock.calls.filter(call => call[1] === COPILOT_PLAN_LOG_TAG);
    expect(trace).toContainEqual(['debug', COPILOT_PLAN_LOG_TAG, 'ACP notification', {
      sessionId: 'mock-session', updateType: 'plan', entryCount: 1,
    }]);
    expect(trace).toContainEqual(['debug', COPILOT_PLAN_LOG_TAG, 'plan output', {
      sessionId: 'mock-session', contentLength: 0,
    }]);
    expect(trace.filter(call => call[2] === 'plan output')).toHaveLength(2);
    expect(JSON.stringify(trace)).not.toContain('private-');
    expect(out).toContainEqual({ type: 'plan', content: '- [~] private-plan-content' });
    expect(out).toContainEqual({ type: 'plan', content: '' });
  } finally { backend.dispose(); log.mockRestore(); }
});

it('marks a no-plan prompt interval and traces tool metadata without tool payloads', async () => {
  const log = vi.spyOn(serverLogger, 'serverLog').mockImplementation(() => {});
  const mock = createMockAcpAgent({ updatesOnPrompt: [
    { sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: 'private-sql-title', kind: 'other', status: 'completed', rawInput: { query: 'private-sql-query' } },
  ] });
  const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
  try {
    await backend.query({ prompt: 'private-prompt', cwd: '/repo' }, () => {});
    const trace = log.mock.calls.filter(call => call[1] === COPILOT_PLAN_LOG_TAG);
    expect(trace.map(call => call[2])).toEqual(['prompt begin', 'ACP notification', 'prompt settled']);
    expect(trace[1][3]).toEqual({ sessionId: 'mock-session', updateType: 'tool_call' });
    expect(trace[2][3]).toEqual({ sessionId: 'mock-session', stopReason: 'end_turn' });
    expect(JSON.stringify(trace)).not.toContain('private-');
  } finally { backend.dispose(); log.mockRestore(); }
});

it('forwards ordinary prompts and native slashes to ACP', async () => {
  const prompts: any[] = [];
  const mock = createMockAcpAgent({ onPrompt: params => prompts.push(params) });
  const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
  const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'original' });
  if (!built.ok) throw new Error(built.error);
  try {
    await backend.query({ prompt: 'original', inputMessage: built.message, cwd: '/repo' }, () => {});
    expect(prompts[0].prompt).toContainEqual({ type: 'text', text: 'original' });
    await backend.query({ prompt: '/mcp', inputMessage: { ...built.message, content: '/mcp' }, cwd: '/repo' }, () => {});
    expect(prompts[1].prompt).toContainEqual({ type: 'text', text: '/mcp' });
    expect(built.message.content).toBe('original');
  } finally { backend.dispose(); }
});

it('keeps ACP sessions usable after authorization failure without a legacy shelf replacement', async () => {
  const sessions: any[] = [];
  const mock = createMockAcpAgent({
    onNewSession: params => sessions.push(params),
    updatesOnPrompt: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still works' }, messageId: 'reply' }],
  });
  const loaded = vi.spyOn(mcpConfig, 'loadProjectedMcpServers').mockReturnValue({
    servers: { shelf: { type: 'http', url: 'http://untrusted.test/mcp' }, 'shelf-extra': { type: 'http', url: 'http://user.test/mcp' } }, errors: [],
  });
  const report = vi.fn();
  const log = vi.fn();
  const start = vi.fn(async () => { throw new ShelfMcpStartupError(SHELF_MCP_FAILURE.AUTHORIZATION, new Error('secret-token')); });
  const lifecycle = createShelfMcpLifecycle({ start, report, log });
  const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: lifecycle.getEndpoint });
  try {
    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: 'hello', cwd: '/repo' }, m => out.push(m));
    expect(sessions[0].mcpServers.map((s: any) => s.name)).toEqual(['shelf-extra']);
    expect(out).toContainEqual(expect.objectContaining({ type: 'stream', content: 'Still works' }));
    expect(out.some(m => m.type === 'error')).toBe(false);
    expect(report).toHaveBeenCalledExactlyOnceWith({ state: SHELF_MCP_STATE.UNAVAILABLE, reason: SHELF_MCP_FAILURE.AUTHORIZATION });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-token');
  } finally { backend.dispose(); loaded.mockRestore(); }
});

it('passes the shared authenticated Shelf endpoint through the ACP mapper', async () => {
  const sessions: unknown[] = [];
  const mock = createMockAcpAgent({ onNewSession: params => sessions.push(params) });
  const backend = createCopilotBackend({
    openAgent: () => ({ target: mock }),
    getShelfMcp: async () => ({ url: 'http://127.0.0.1:9999/mcp', headers: { Authorization: 'Bearer endpoint-token' } }),
  });
  try {
    await backend.gatherCapabilities!('/tmp/project');
    expect(sessions).toContainEqual(expect.objectContaining({
      mcpServers: expect.arrayContaining([{ type: 'http', name: 'shelf', url: 'http://127.0.0.1:9999/mcp', headers: [{ name: 'Authorization', value: 'Bearer endpoint-token' }] }]),
    }));
  } finally { backend.dispose(); }
});
const COPILOT_PLAN_MODE_ID = 'https://agentclientprotocol.com/protocol/session-modes#plan';

// Copilot-shaped session state (matches F5's measured `copilot --acp` catalog):
// URI modes agent/plan/autopilot, model list, thought_level effort. Proves copilot
// maps through the SHARED toolkit — no copilot-specific capability code (the N=2
// layering finding: capability mapping already belongs in acp/, not per-provider).
const COPILOT_MODES = {
  currentModeId: COPILOT_AGENT_MODE_ID,
  availableModes: [
    { id: COPILOT_AGENT_MODE_ID, name: 'agent' },
    { id: COPILOT_PLAN_MODE_ID, name: 'plan' },
    { id: COPILOT_AUTOPILOT_MODE_ID, name: 'autopilot' },
  ],
} as unknown as SessionModeState;

const COPILOT_CONFIG = [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    currentValue: 'claude-sonnet-5',
    options: [
      { value: 'claude-sonnet-5', name: 'Claude Sonnet 5' },
      { value: 'gpt-5.4', name: 'GPT-5.4' },
    ],
  },
  {
    id: 'reasoning_effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'medium',
    options: [
      { value: 'low', name: 'low' },
      { value: 'medium', name: 'medium' },
      { value: 'high', name: 'high' },
    ],
  },
  {
    id: 'allow_all',
    name: 'Allow all',
    description: 'Allow all tool permissions',
    category: 'permissions',
    type: 'select',
    currentValue: 'off',
    options: [
      { value: 'off', name: 'Off', description: 'Ask before protected tools' },
      { value: 'on', name: 'On', description: 'Allow protected tools' },
    ],
  },
] as unknown as SessionConfigOption[];

const COPILOT_MODE_CONFIG = {
  id: 'mode',
  name: 'Mode',
  category: 'mode',
  type: 'select',
  currentValue: COPILOT_AGENT_MODE_ID,
  options: [
    { value: COPILOT_AGENT_MODE_ID, name: 'Agent' },
    { value: COPILOT_PLAN_MODE_ID, name: 'Plan' },
    { value: COPILOT_AUTOPILOT_MODE_ID, name: 'Autopilot' },
  ],
} as unknown as SessionConfigOption;

const PERMISSION_OPTIONS: PermissionOption[] = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
];

function withConfigSelection(
  configOptions: SessionConfigOption[],
  configId: string,
  value: string,
): SessionConfigOption[] {
  return configOptions.map((option) => (
    option.id === configId && option.type === 'select'
      ? { ...option, currentValue: value }
      : option
  ));
}

describe('acp-copilot backend (via mock ACP agent)', () => {
  it('previews and applies effort advertised only after switching the model', async () => {
    const buildAgent = () => {
      let options = structuredClone<SessionConfigOption[]>(COPILOT_CONFIG);
      const onPrompt = vi.fn();
      const onNewSession = vi.fn();
      const onCloseSession = vi.fn();
      const onSetConfigOption = vi.fn((params: unknown) => {
        const { configId, value } = params as { configId: string; value: string };
        options = options.map(option => {
          if (option.type !== 'select') return option;
          if (option.id === configId) return { ...option, currentValue: value };
          if (configId === 'model' && option.id === 'reasoning_effort') {
            return { ...option, currentValue: 'high', options: [{ value: 'high', name: 'High' }, { value: 'max', name: 'Max' }] };
          }
          return option;
        });
      });
      const target = createMockAcpAgent({ agentCapabilities: { sessionCapabilities: { close: {} } },
        configOptions: options, get configOptionsOnSetConfigOption() { return options; },
        onSetConfigOption, onNewSession, onCloseSession, onPrompt });
      return { target, onPrompt, onNewSession, onCloseSession, onSetConfigOption };
    };
    const preview = buildAgent();
    const child = buildAgent();
    const openAgent = vi.fn().mockReturnValueOnce(preview).mockReturnValueOnce(child);
    const backend = createCopilotBackend({ openAgent, getShelfMcp: async () => null });
    const prefs = { model: 'gpt-5.4', effort: 'max' };
    try {
      await expect(backend.queryPreferenceOptions!({ cwd: '/parent', signal: new AbortController().signal }, prefs))
        .resolves.toMatchObject({ effort: { state: 'available', options: [{ value: 'high' }, { value: 'max' }] } });
      expect(preview.onNewSession).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/parent', mcpServers: [] }));
      expect(preview.onCloseSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'mock-session' });
      const caps = await backend.gatherCapabilities!('/child', undefined, prefs, undefined, undefined, undefined, prefs);
      expect(caps).toMatchObject({ currentModel: prefs.model, currentEffort: prefs.effort });
      expect(child.onNewSession).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/child' }));
      expect(child.onSetConfigOption.mock.calls.map(([params]) => params)).toEqual([
        expect.objectContaining({ configId: 'model', value: prefs.model }),
        expect.objectContaining({ configId: 'reasoning_effort', value: prefs.effort }),
      ]);
      expect(preview.onPrompt).not.toHaveBeenCalled();
      expect(child.onPrompt).not.toHaveBeenCalled();
      expect(child.onCloseSession).not.toHaveBeenCalled();
    } finally { backend.dispose(); }
  });
  it('confirms direct ACP settings from response snapshots without timeline or idle events', async () => {
    let liveConfig = COPILOT_CONFIG;
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG,
      get configOptionsOnSetConfigOption() { return liveConfig; },
      onSetConfigOption(params) { const p = params as { configId: string; value: string }; liveConfig = withConfigSelection(liveConfig, p.configId, p.value); },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    try {
      await backend.gatherCapabilities!('/repo');
      const out: OutgoingMessage[] = [];
      expect(backend.configRequiresIdle!('effort')).toBe(false);
      expect(backend.configRequiresIdle!('nativeMode')).toBe(true);
      await backend.configure!({ key: 'effort', value: 'high' }, m => out.push(m));
      expect(out).toContainEqual(expect.objectContaining({ type: 'capabilities', currentEffort: 'high' }));
      expect(out.every(m => m.type === 'capabilities')).toBe(true);
    } finally { backend.dispose(); }
  });
  it('publishes validated context without credit or execution state, while forwarding reply text', async () => {
    const log = vi.spyOn(serverLogger, 'serverLog').mockImplementation(() => {});
    const mock = createMockAcpAgent({ updatesOnPrompt: [
      { sessionUpdate: 'usage_update', used: 100, size: 1000, cost: { amount: 0.25, currency: 'USD' }, _meta: { secret: 'DO-NOT-LOG' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still works' }, messageId: 'reply' },
    ] });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: 'PRIVATE-PROMPT', cwd: '/tmp/project' }, (m) => out.push(m));
      expect(out).toContainEqual({ type: 'status', contextUsage: { text: 'ctx: 10%', severity: 'normal' } });
      expect(out).not.toContainEqual(expect.objectContaining({ credits: expect.anything() }));
      expect(out).toContainEqual(expect.objectContaining({ type: 'stream', content: 'Still works' }));
      const logs = JSON.stringify(log.mock.calls);
      expect(logs).toContain('usage_update');
      expect(logs).toContain('prompt_started');
      expect(logs).toContain('prompt_settled');
      expect(logs).not.toContain('DO-NOT-LOG');
      expect(logs).not.toContain('PRIVATE-PROMPT');
    } finally {
      backend.dispose();
      log.mockRestore();
    }
  });

  it('suppresses a zero context limit rather than fabricating ctx: 0%', async () => {
    const mock = createMockAcpAgent({ updatesOnPrompt: [
      { sessionUpdate: 'usage_update', used: 0, size: 0 },
    ] });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: 'hi', cwd: '/tmp/project' }, (m) => out.push(m));
      expect(out).not.toContainEqual(expect.objectContaining({ contextUsage: expect.anything() }));
    } finally {
      backend.dispose();
    }
  });

  it('ignores invalid counts and accepts authoritative zero usage', async () => {
    const mock = createMockAcpAgent({ updatesOnPrompt: [
      { sessionUpdate: 'usage_update', used: 101, size: 100 },
      { sessionUpdate: 'usage_update', used: -1, size: 100 },
      { sessionUpdate: 'usage_update', used: 0, size: 100 },
    ] });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: 'hi', cwd: '/tmp/project' }, m => out.push(m));
      expect(out.filter(m => m.type === 'status' && m.contextUsage)).toEqual([
        { type: 'status', contextUsage: { text: 'ctx: 0%', severity: 'normal' } },
      ]);
    } finally { backend.dispose(); }
  });

  it('observes restored usage before an output sink is bound', async () => {
    const log = vi.spyOn(serverLogger, 'serverLog').mockImplementation(() => {});
    const mock = createMockAcpAgent({ updatesOnLoadSession: [
      { sessionUpdate: 'usage_update', used: 50, size: 100 },
    ] });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    try {
      await backend.gatherCapabilities!('/tmp/project', undefined, undefined, undefined, undefined, {
        sessionId: 'shelf-session', provider: 'copilot', updatedAt: 1, lastSdkSessionId: 'saved-session',
      });
      expect(log.mock.calls).toContainEqual([
        'info', 'copilot-usage', 'usage_update',
        expect.objectContaining({ sessionId: 'saved-session', phase: 'session_pending', outputBound: false }),
      ]);
      expect(log.mock.calls).toContainEqual([
        'info', 'copilot-usage', 'session_settled',
        expect.objectContaining({ sessionId: 'saved-session', result: 'loaded' }),
      ]);
    } finally {
      backend.dispose();
      log.mockRestore();
    }
  });

  it('publishes early restored usage when the session sink binds', async () => {
    const mock = createMockAcpAgent({ updatesOnLoadSession: [
      { sessionUpdate: 'usage_update', used: 50, size: 100 },
    ] });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    try {
      await backend.gatherCapabilities!('/tmp/project', undefined, undefined, undefined, undefined, {
        sessionId: 'shelf-session', provider: 'copilot', updatedAt: 1, lastSdkSessionId: 'saved-session',
      });
      backend.bindSessionSend!(m => out.push(m));
      expect(out).toContainEqual({ type: 'status', contextUsage: { text: 'ctx: 50%', severity: 'warning' } });
      out.length = 0;
      backend.reconnect!();
      backend.bindSessionSend!(m => out.push(m));
      expect(out).not.toContainEqual(expect.objectContaining({ contextUsage: expect.objectContaining({ text: 'ctx: 50%' }) }));
    } finally { backend.dispose(); }
  });

  it('publishes late usage without reopening execution and clears it on session replacement', async () => {
    const mock = createMockAcpAgent({ updatesAfterPrompt: [
      { sessionUpdate: 'usage_update', used: 80, size: 100 },
    ] });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    backend.bindSessionSend!(m => out.push(m));
    try {
      await backend.query({ prompt: 'hi', cwd: '/tmp/project' }, m => out.push(m));
      await vi.waitFor(() => expect(out).toContainEqual({ type: 'status', contextUsage: { text: 'ctx: 80%', severity: 'critical' } }));
      out.length = 0;
      await backend.query({ prompt: '/clear', cwd: '/tmp/project' }, m => out.push(m));
      expect(out).toContainEqual({ type: 'status', contextUsage: null });
      expect(out).not.toContainEqual(expect.objectContaining({ contextUsage: expect.objectContaining({ text: 'ctx: 80%' }) }));
    } finally { backend.dispose(); }
  });

  it('confirms cancellation of the assigned prompt and retains the Copilot session', async () => {
    let promptStarted!: () => void;
    const started = new Promise<void>(resolve => { promptStarted = resolve; });
    const onCancel = vi.fn();
    const kill = vi.fn();
    const target = createMockAcpAgent({ waitForCancelOnPrompt: true, stopReason: 'cancelled', onPrompt: promptStarted, onCancel });
    const backend = createCopilotBackend({ openAgent: () => ({ target, child: { kill } as unknown as ChildProcess }), getShelfMcp: async () => null });
    let interrupt!: () => Promise<void>;
    const turn = backend.query({ prompt: 'work', cwd: '/tmp/project', bindWorkInterrupt: cb => { interrupt = cb; } }, () => {});
    await started;
    await interrupt();
    await turn;
    await expect(interrupt()).rejects.toThrow('no longer active');
    expect(onCancel).toHaveBeenCalledWith({ sessionId: 'mock-session' });
    expect(kill).not.toHaveBeenCalled();
    backend.dispose();
  });

  it.each(['resume', 'load'] as const)('closes the CLI after cancelled and restores the persisted session via %s', async (restoreMethod) => {
    let promptStarted!: () => void;
    const started = new Promise<void>((resolve) => { promptStarted = resolve; });
    let cancelParams: unknown;
    const mock = createMockAcpAgent({
      waitForCancelOnPrompt: true,
      stopReason: 'cancelled',
      onPrompt: () => promptStarted(),
      onCancel: (params) => { cancelParams = params; },
    });
    const kill = vi.fn(() => true);
    const child = Object.assign(new EventEmitter(), { kill, exitCode: null, signalCode: null }) as unknown as ChildProcess;
    const resume = vi.fn();
    const newSession = vi.fn();
    const next = createMockAcpAgent({
      agentCapabilities: restoreMethod === 'resume' ? { sessionCapabilities: { resume: {} } } : { loadSession: true },
      onResumeSession: resume,
      onLoadSession: resume,
      onNewSession: newSession,
      updatesOnPrompt: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'continued' } }],
    });
    const openAgent = vi.fn()
      .mockReturnValueOnce({ target: mock, child })
      .mockReturnValue({ target: next });
    const backend = createCopilotBackend({ openAgent, getShelfMcp: async () => null });

    const queryDone = backend.query({ prompt: 'keep working', cwd: '/tmp/project' }, () => {});
    await started;
    const stopping = backend.stop();
    await vi.waitFor(() => expect(kill).toHaveBeenCalledOnce());
    expect(backend.canHibernate!()).toBe(true);
    child.emit('exit', null, 'SIGTERM');
    await expect(stopping).resolves.toBeUndefined();
    await queryDone;

    expect(cancelParams).toEqual({ sessionId: 'mock-session' });
    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: 'continue', cwd: '/tmp/project', restoreContext: {
      sessionId: 'shelf-session', provider: 'copilot', updatedAt: 1, lastSdkSessionId: 'mock-session',
    } }, message => out.push(message));
    expect(openAgent).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mock-session' }));
    expect(newSession).not.toHaveBeenCalled();
    expect(out).toContainEqual(expect.objectContaining({ type: 'stream', content: 'continued' }));
    backend.dispose();
  });

  it.each(['resume', 'load', 'missing'] as const)('restores only the stopped session for a permission edit (%s)', async method => {
    let promptStarted!: () => void;
    const started = new Promise<void>(resolve => { promptStarted = resolve; });
    const first = createMockAcpAgent({ configOptions: COPILOT_CONFIG, waitForCancelOnPrompt: true,
      stopReason: 'cancelled', onPrompt: promptStarted });
    const restore = vi.fn();
    const setPermission = vi.fn();
    const newSession = vi.fn();
    const prompt = vi.fn();
    const next = createMockAcpAgent({
      agentCapabilities: method === 'resume' ? { sessionCapabilities: { resume: {} } } : { loadSession: true },
      onResumeSession: restore, onLoadSession: restore, onPrompt: prompt, onNewSession: newSession,
      loadSessionError: method === 'missing' ? 'Resource not found: Session mock-session not found' : undefined,
      configOptions: COPILOT_CONFIG, onSetConfigOption: setPermission,
      configOptionsOnSetConfigOption: withConfigSelection(COPILOT_CONFIG, 'allow_all', 'on'),
    });
    const openAgent = vi.fn().mockReturnValueOnce({ target: first }).mockReturnValue({ target: next });
    const backend = createCopilotBackend({ openAgent, getShelfMcp: async () => null });
    try {
      const turn = backend.query({ cwd: '/repo', prompt: 'started work' }, () => {});
      await started;
      await backend.stop();
      await turn;
      await backend.stop();
      expect(openAgent).toHaveBeenCalledTimes(1);
      expect(backend.canHibernate!()).toBe(false);
      if (method === 'resume') {
        await backend.ensureConversation!();
        expect(backend.canHibernate!()).toBe(true);
      }
      const events: OutgoingMessage[] = [];
      const edit = backend.configure!({ key: 'nativePermission', value: 'on' }, event => events.push(event));
      if (method === 'missing') {
        await expect(edit).rejects.toThrow('The setting was not applied');
        expect(setPermission).not.toHaveBeenCalled();
        expect(events).toEqual([]);
      } else {
        await edit;
        expect(setPermission).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mock-session', configId: 'allow_all', value: 'on' }));
        expect(events).toContainEqual(expect.objectContaining({ type: 'capabilities', permissionControl:
          expect.objectContaining({ permission: expect.objectContaining({ currentValue: 'on' }) }) }));
      }
      expect(restore).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'mock-session', cwd: '/repo' }));
      expect(newSession).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
    } finally { backend.dispose(); }
  });

  it.each([true, false])('reports the unexpected stop reason when CLI kill returns %s', async (killed) => {
    let promptStarted!: () => void;
    const started = new Promise<void>((resolve) => { promptStarted = resolve; });
    const mock = createMockAcpAgent({
      waitForCancelOnPrompt: true,
      stopReason: 'end_turn',
      onPrompt: () => promptStarted(),
    });
    const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
    const kill = vi.fn(() => {
      if (killed) queueMicrotask(() => child.emit('exit', null, 'SIGTERM'));
      return killed;
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock, child: Object.assign(child, { kill }) as unknown as ChildProcess }), getShelfMcp: async () => null });

    const queryDone = backend.query({ prompt: 'keep working', cwd: '/tmp/project' }, () => {});
    await started;
    await expect(backend.stop()).rejects.toThrow('expected cancelled, received end_turn');
    await queryDone;
    expect(kill).toHaveBeenCalledOnce();
    backend.dispose();
  });

  it('reports failure when the CLI cannot be terminated instead of confirming stop', async () => {
    const mock = createMockAcpAgent();
    const backend = createCopilotBackend({
      openAgent: () => ({ target: mock, child: Object.assign(new EventEmitter(), { kill: () => false, exitCode: null, signalCode: null }) as unknown as ChildProcess }),
      getShelfMcp: async () => null,
    });
    try {
      await backend.query({ prompt: 'work', cwd: '/tmp/project' }, () => {});
      await expect(backend.stop()).rejects.toThrow('Could not terminate CLI');
    } finally { backend.dispose(); }
  });

  it('still sends session/cancel after the prompt response has settled', async () => {
    let cancelParams: unknown;
    let connectionCount = 0;
    const mock = createMockAcpAgent({
      onCancel: (params) => { cancelParams = params; },
    });
    const backend = createCopilotBackend({
      openAgent: () => { connectionCount++; return { target: mock }; },
      getShelfMcp: async () => null,
    });

    await backend.query({ prompt: 'start autopilot work', cwd: '/tmp/project' }, () => {});
    await expect(backend.stop()).resolves.toBeUndefined();
    await backend.query({ prompt: 'resume after forced stop', cwd: '/tmp/project' }, () => {});

    expect(cancelParams).toEqual({ sessionId: 'mock-session' });
    expect(connectionCount).toBe(2);
    backend.dispose();
  });

  it('forwards prompt text deltas and terminates with idle', async () => {
    const updates: SessionUpdate[] = [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' }, messageId: 'm1' },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' }, messageId: 'm1' },
    ];
    let promptSeen: unknown;
    const mock = createMockAcpAgent({ updatesOnPrompt: updates, onPrompt: (p) => { promptSeen = p; } });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: 'hi', cwd: '/tmp/project' }, (m) => out.push(m));

    expect(promptSeen).toBeTruthy();
    // Text is a delta stream; the renderer is the sole accumulator/finalizer.
    const streams = out.filter(message => message.type === 'stream');
    expect(streams).toEqual([
      { type: 'stream', msgId: expect.any(String), streamType: 'text', content: 'Hello ' },
      { type: 'stream', msgId: streams[0]?.msgId, streamType: 'text', content: 'world' },
    ]);
    expect(out).not.toContainEqual(expect.objectContaining({ type: 'message', msgId: streams[0]?.msgId, msgType: 'reply' }));
    // New session id persisted for later resume.
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'mock-session' } });
    // Turn ALWAYS ends idle (renderer spinner/queue latch depends on it).
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });

    backend.dispose();
  });

  it('sends a file link for ordinary Copilot chat and rejects it for a native command', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-copilot-attachment-'));
    const uploadDir = path.join(cwd, SHELF_UPLOAD_DIR_REL);
    const filename = path.join(uploadDir, 'report.txt');
    const onPrompt = vi.fn();
    const target = createMockAcpAgent({ onPrompt, commandsOnNewSession: [{ name: 'compact', description: 'Compact' }] });
    const backend = createCopilotBackend({ openAgent: () => ({ target }), getShelfMcp: async () => null });
    const attachments = [{ kind: 'file' as const, path: filename, displayPath: 'report.txt', name: 'report.txt' }];
    try {
      await fs.mkdir(uploadDir, { recursive: true });
      await fs.writeFile(filename, 'fixture');
      await backend.query({ cwd, prompt: 'inspect', attachments }, () => {});
      expect(onPrompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: [
        { type: 'text', text: 'inspect' },
        { type: 'resource_link', uri: pathToFileURL(await fs.realpath(filename)).href, name: 'report.txt', size: 7 },
      ] }));
      const wire: OutgoingMessage[] = [];
      await backend.query({ cwd, prompt: '/compact', attachments }, message => wire.push(message));
      expect(onPrompt).toHaveBeenCalledTimes(1);
      expect(wire).toContainEqual(expect.objectContaining({ type: 'error', error: expect.stringContaining('unsupported_attachments') }));
    } finally {
      backend.dispose();
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it('replaces the ACP session for bare /clear without prompting and reapplies confirmed config', async () => {
    let newSessions = 0;
    const prompts: unknown[] = [];
    const setModes: Array<{ modeId?: string }> = [];
    const setConfigs: Array<{ configId?: string; value?: string }> = [];
    let liveConfig = COPILOT_CONFIG;
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      get configOptions() { return liveConfig; },
      get configOptionsOnSetConfigOption() { return liveConfig; },
      commandsOnNewSession: [
        { name: 'compact', description: 'Summarize conversation' },
        { name: 'new', description: 'Start over' },
        { name: 'reset', description: 'Reset conversation' },
      ],
      onNewSession: () => { newSessions += 1; },
      onPrompt: (params) => prompts.push(params),
      onSetMode: (params) => setModes.push(params as { modeId?: string }),
      onSetConfigOption: (params) => {
        const call = params as { configId?: string; value?: string };
        setConfigs.push(call);
        if (call.configId && call.value) {
          liveConfig = withConfigSelection(liveConfig, call.configId, call.value);
        }
      },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    const caps = await backend.gatherCapabilities!('/tmp/project');
    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: '/clear', cwd: '/tmp/project' }, (message) => out.push(message));

    expect(caps.slashCommands).toEqual([
      { name: 'compact', description: 'Summarize conversation' },
      { name: 'clear', description: 'Clear conversation context' },
    ]);
    expect(newSessions).toBe(2);
    expect(prompts).toEqual([]);
    expect(setModes).toEqual([expect.objectContaining({ modeId: COPILOT_AGENT_MODE_ID })]);
    expect(setConfigs.map(({ configId, value }) => ({ configId, value }))).toEqual([
      { configId: 'model', value: 'claude-sonnet-5' },
      { configId: 'reasoning_effort', value: 'medium' },
      { configId: 'allow_all', value: 'off' },
    ]);
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
    expect(out).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'mock-session' } });
    expect(out).toContainEqual({ type: 'status', contextUsage: null });
    expect(out).toContainEqual(expect.objectContaining({
      type: 'message',
      msgType: 'system',
      content: 'Copilot context cleared.',
    }));
    expect(sessionOut.filter((message) => message.type === 'capabilities')).toHaveLength(1);
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
    backend.dispose();
  });

  it('sends only the trailing /clear prompt after the replacement session initializes', async () => {
    let newSessions = 0;
    const prompts: Array<{ prompt?: unknown }> = [];
    const mock = createMockAcpAgent({
      onNewSession: () => { newSessions += 1; },
      onPrompt: (params) => prompts.push(params as { prompt?: unknown }),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    await backend.gatherCapabilities!('/tmp/project');

    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: '/clear inspect the new task', cwd: '/tmp/project' }, (message) => out.push(message));

    expect(newSessions).toBe(2);
    expect(prompts).toHaveLength(1);
    expect(prompts[0].prompt).toEqual([{ type: 'text', text: 'inspect the new task' }]);
    expect(out).toContainEqual(expect.objectContaining({
      type: 'message', msgType: 'system', content: 'Copilot context cleared.',
    }));
    backend.dispose();
  });

  it('rejects /new and /reset aliases without creating a session or prompting Copilot', async () => {
    let newSessions = 0;
    const prompts: unknown[] = [];
    const mock = createMockAcpAgent({
      onNewSession: () => { newSessions += 1; },
      onPrompt: (params) => prompts.push(params),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    for (const command of ['/new', '/reset']) {
      const out: OutgoingMessage[] = [];
      await backend.query({ prompt: command, cwd: '/tmp/project' }, (message) => out.push(message));
      expect(out).toContainEqual(expect.objectContaining({
        type: 'message',
        msgType: 'error',
        content: `${command} is not supported. Use /clear to start with a fresh context.`,
      }));
      expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
    }

    expect(newSessions).toBe(0);
    expect(prompts).toEqual([]);
    backend.dispose();
  });

  it('does not send a trailing prompt when replacement initialization fails', async () => {
    const prompts: unknown[] = [];
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      setConfigOptionError: 'replacement config rejected',
      onPrompt: (params) => prompts.push(params),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const out: OutgoingMessage[] = [];
    await backend.query(
      { prompt: '/clear do not send this', cwd: '/tmp/project' },
      (message) => out.push(message),
    );

    expect(prompts).toEqual([]);
    expect(out).toContainEqual(expect.objectContaining({
      type: 'error',
      error: expect.stringContaining('Internal error'),
    }));
    expect(out).not.toContainEqual(expect.objectContaining({
      type: 'message', msgType: 'system', content: 'Copilot context cleared.',
    }));
    backend.dispose();
  });

  it.each(['task_complete', 'Task completion'])('keeps Autopilot active until %s finishes after the prompt response', async (title) => {
    const autopilotModes = { ...COPILOT_MODES, currentModeId: COPILOT_AUTOPILOT_MODE_ID } as SessionModeState;
    const mock = createMockAcpAgent({
      modes: autopilotModes,
      updatesOnPrompt: [{
        sessionUpdate: 'tool_call',
        toolCallId: 'task-complete-late',
        title,
        kind: 'other',
        status: 'in_progress',
      }],
      updatesAfterPrompt: [{
        sessionUpdate: 'tool_call_update',
        toolCallId: 'task-complete-late',
        status: 'completed',
        rawOutput: { content: 'finished after prompt response' },
      } as unknown as SessionUpdate],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    let settled = false;

    const queryDone = backend.query(
      { prompt: 'finish the task', cwd: '/tmp/project' },
      (message) => out.push(message),
    ).then(() => { settled = true; });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(out).not.toContainEqual({ type: 'status', state: 'idle' });

    await queryDone;
    expect(out).toContainEqual(expect.objectContaining({
      type: 'message',
      msgId: expect.any(String),
      msgType: 'reply',
      content: 'finished after prompt response',
    }));
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });

    backend.dispose();
  });

  it.each(['task_complete', 'Task completion'])('recognizes %s completed before end_turn without a terminal title', async (title) => {
    const mock = createMockAcpAgent({
      modes: { ...COPILOT_MODES, currentModeId: COPILOT_AUTOPILOT_MODE_ID } as SessionModeState,
      updatesOnPrompt: [
        { sessionUpdate: 'tool_call', toolCallId: 'early-completion', title, status: 'pending' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'early-completion', status: 'completed' },
      ],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    try {
      await backend.query({ prompt: 'finish', cwd: '/tmp/project' }, (message) => out.push(message));
      expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
      expect(out.filter((message) => message.type === 'message')).toEqual([]);
    } finally {
      backend.dispose();
    }
  });

  it('does not treat a similar title or another completed tool ID as completion', async () => {
    const mock = createMockAcpAgent({
      modes: { ...COPILOT_MODES, currentModeId: COPILOT_AUTOPILOT_MODE_ID } as SessionModeState,
      updatesOnPrompt: [
        { sessionUpdate: 'tool_call', toolCallId: 'real', title: 'Task completion', status: 'pending' },
        { sessionUpdate: 'tool_call', toolCallId: 'other', title: 'Task completion check', status: 'completed' },
      ],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    let settled = false;
    const done = backend.query({ prompt: 'work', cwd: '/tmp/project' }, (message) => out.push(message))
      .then(() => { settled = true; });
    await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
    expect(settled).toBe(false);
    expect(out).not.toContainEqual({ type: 'status', state: 'idle' });
    backend.dispose();
    await done;
  });

  it('settles an advertised slash command in Autopilot without waiting for task_complete', async () => {
    const autopilotModes = { ...COPILOT_MODES, currentModeId: COPILOT_AUTOPILOT_MODE_ID } as SessionModeState;
    const mock = createMockAcpAgent({
      modes: autopilotModes,
      commandsOnNewSession: [{ name: 'compact', description: 'Summarize conversation' }],
      updatesOnPrompt: [{
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Compacted conversation history.' },
      } as SessionUpdate],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    let settled = false;
    const queryDone = backend.query(
      { prompt: '/compact', cwd: '/tmp/project' },
      (message) => out.push(message),
    ).then(() => { settled = true; });

    await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
    const settledAtPromptEnd = settled;
    if (!settled) await backend.stop();
    await queryDone;

    expect(settledAtPromptEnd).toBe(true);
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
    backend.dispose();
  });

  it('still waits for task_complete when slash-like text was not advertised as a command', async () => {
    const autopilotModes = { ...COPILOT_MODES, currentModeId: COPILOT_AUTOPILOT_MODE_ID } as SessionModeState;
    const mock = createMockAcpAgent({
      modes: autopilotModes,
      updatesOnPrompt: [{
        sessionUpdate: 'tool_call',
        toolCallId: 'slash-like-task-complete',
        title: 'task_complete',
        kind: 'other',
        status: 'in_progress',
      }],
      updatesAfterPrompt: [{
        sessionUpdate: 'tool_call_update',
        toolCallId: 'slash-like-task-complete',
        status: 'completed',
      } as SessionUpdate],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    let settled = false;
    const queryDone = backend.query(
      { prompt: '/not_an_advertised_command', cwd: '/tmp/project' },
      (message) => out.push(message),
    ).then(() => { settled = true; });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(out).not.toContainEqual({ type: 'status', state: 'idle' });

    await queryDone;
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });
    backend.dispose();
  });

  it('keeps an execution active when Copilot reports Autopilot after the prompt starts', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      updatesOnPrompt: [
        {
          sessionUpdate: 'current_mode_update',
          currentModeId: COPILOT_AUTOPILOT_MODE_ID,
        },
        {
          sessionUpdate: 'tool_call',
          toolCallId: 'late-mode-task-complete',
          title: 'task_complete',
          kind: 'other',
          status: 'in_progress',
        },
      ],
      updatesAfterPrompt: [{
        sessionUpdate: 'tool_call_update',
        toolCallId: 'late-mode-task-complete',
        status: 'completed',
        rawOutput: { content: 'finished after the authoritative mode update' },
      } as unknown as SessionUpdate],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    let settled = false;

    const queryDone = backend.query(
      { prompt: 'continue in restored autopilot', cwd: '/tmp/project' },
      (message) => out.push(message),
    ).then(() => { settled = true; });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(out).not.toContainEqual({ type: 'status', state: 'idle' });

    await queryDone;
    expect(out).toContainEqual(expect.objectContaining({
      type: 'message',
      msgId: expect.any(String),
      msgType: 'reply',
      content: 'finished after the authoritative mode update',
    }));
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });

    backend.dispose();
  });

  it('keeps a restored Autopilot session active when its mode update arrives during load', async () => {
    const mock = createMockAcpAgent({
      sessionId: 'persisted-acp-session',
      // The load response can lag behind the authoritative notification emitted
      // during replay. This mirrors Copilot restoring its persisted native mode.
      modes: COPILOT_MODES,
      updatesOnLoadSession: [{
        sessionUpdate: 'current_mode_update',
        currentModeId: COPILOT_AUTOPILOT_MODE_ID,
      }],
      updatesOnPrompt: [{
        sessionUpdate: 'tool_call',
        toolCallId: 'restored-task-complete',
        title: 'task_complete',
        kind: 'other',
        status: 'in_progress',
      }],
      updatesAfterPrompt: [{
        sessionUpdate: 'tool_call_update',
        toolCallId: 'restored-task-complete',
        status: 'completed',
        rawOutput: { content: 'restored autopilot finished' },
      } as unknown as SessionUpdate],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const restoreContext = {
      sessionId: 'shelf-session',
      provider: 'copilot' as const,
      updatedAt: 1,
      lastSdkSessionId: 'persisted-acp-session',
    };

    const caps = await backend.gatherCapabilities!(
      '/tmp/project', 'shelf-session', undefined, undefined, 'app-1', restoreContext,
    );
    const out: OutgoingMessage[] = [];
    await backend.query({
      prompt: 'continue autopilot', cwd: '/tmp/project', appId: 'app-1', restoreContext,
    }, (message) => out.push(message));
    await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

    const replyIndex = out.findIndex((message) =>
      message.type === 'message' && message.msgType === 'reply' && message.content === 'restored autopilot finished');
    const idleIndex = out.findIndex((message) => message.type === 'status' && message.state === 'idle');
    expect(replyIndex).toBeGreaterThanOrEqual(0);
    expect(idleIndex).toBeGreaterThan(replyIndex);
    expect(caps.permissionControl).toMatchObject({
      strategy: 'native',
      mode: { currentValue: COPILOT_AUTOPILOT_MODE_ID },
    });

    backend.dispose();
  });

  it('releases a post-prompt Autopilot completion wait when the user stops', async () => {
    const autopilotModes = { ...COPILOT_MODES, currentModeId: COPILOT_AUTOPILOT_MODE_ID } as SessionModeState;
    let cancelParams: unknown;
    const mock = createMockAcpAgent({
      modes: autopilotModes,
      updatesOnPrompt: [{
        sessionUpdate: 'tool_call',
        toolCallId: 'task-complete-stopped',
        title: 'task_complete',
        kind: 'other',
        status: 'in_progress',
      }],
      onCancel: (params) => { cancelParams = params; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];
    const queryDone = backend.query(
      { prompt: 'keep working', cwd: '/tmp/project' },
      (message) => out.push(message),
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(backend.stop()).resolves.toBeUndefined();
    await queryDone;

    expect(cancelParams).toEqual({ sessionId: 'mock-session' });
    expect(out).not.toContainEqual(expect.objectContaining({ type: 'error' }));
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });

    backend.dispose();
  });

  it('does not prepend Copilot internal prompt supersession as user cancellation', async () => {
    const mock = createMockAcpAgent({
      updatesByPrompt: [
        [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first answer' } } as SessionUpdate],
        [
          // copilot --acp calls session.abort() at the start of every prompt. If
          // prior work is still settling, its session.info is flattened into an
          // ordinary agent_message_chunk before the new answer.
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: COPILOT_ACP_CANCELLATION_NOTICE } } as SessionUpdate,
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Info: unrelated provider notice' } } as SessionUpdate,
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second answer' } } as SessionUpdate,
        ],
      ],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    await backend.query({ prompt: 'first', cwd: '/tmp/project' }, () => {});
    const secondOut: OutgoingMessage[] = [];
    await backend.query({ prompt: 'second', cwd: '/tmp/project' }, (message) => secondOut.push(message));

    expect(secondOut).not.toContainEqual(expect.objectContaining({
      type: 'stream',
      streamType: 'text',
      content: COPILOT_ACP_CANCELLATION_NOTICE,
    }));
    expect(secondOut).toContainEqual(expect.objectContaining({
      type: 'stream',
      streamType: 'text',
      content: 'second answer',
    }));
    expect(secondOut).toContainEqual(expect.objectContaining({
      type: 'stream',
      streamType: 'text',
      content: 'Info: unrelated provider notice',
    }));
    backend.dispose();
  });

  it('exposes separate provider-native mode and permission controls', async () => {
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const caps = await backend.gatherCapabilities!('/tmp/project');

    expect(caps.models.map((m) => m.value)).toEqual(['claude-sonnet-5', 'gpt-5.4']);
    expect(caps.effortLevels.map((e) => e.value)).toEqual(['low', 'medium', 'high']);
    expect(caps.permissionModes).toEqual([]);
    expect(caps.permissionControl).toEqual({
      strategy: 'native',
      mode: {
        label: 'Mode',
        currentValue: COPILOT_AGENT_MODE_ID,
        options: [
          { value: COPILOT_AGENT_MODE_ID, displayName: 'agent' },
          { value: COPILOT_PLAN_MODE_ID, displayName: 'plan' },
          { value: COPILOT_AUTOPILOT_MODE_ID, displayName: 'autopilot', severity: 'warning' },
        ],
      },
      permission: {
        label: 'Allow all',
        description: 'Allow all tool permissions',
        currentValue: 'off',
        options: [
          { value: 'off', displayName: 'Off', description: 'Ask before protected tools' },
          { value: 'on', displayName: 'On', description: 'Allow protected tools', severity: 'critical' },
        ],
      },
    });
    expect(caps.authRequired).toBeUndefined();
    expect((caps as unknown as Record<string, unknown>).currentModel).toBe('claude-sonnet-5');
    expect((caps as unknown as Record<string, unknown>).currentEffort).toBe('medium');
    expect((caps as unknown as Record<string, unknown>).currentPermissionMode).toBeUndefined();

    backend.dispose();
  });

  it('surfaces slash commands from available_commands_update in capabilities', async () => {
    const mock = createMockAcpAgent({
      commandsOnNewSession: [
        { name: 'compact', description: 'Summarize conversation' },
        { name: 'review', description: 'Review changes' },
      ],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const caps = await backend.gatherCapabilities!('/tmp/project');
    expect(caps.slashCommands).toEqual([
      { name: 'compact', description: 'Summarize conversation' },
      { name: 'review', description: 'Review changes' },
      { name: 'clear', description: 'Clear conversation context' },
    ]);

    backend.dispose();
  });

  it('declares its skill scan target as $COPILOT_HOME/skills (agent-server projects there)', () => {
    const backend = createCopilotBackend({ openAgent: () => ({ target: createMockAcpAgent() }), getShelfMcp: async () => null });
    expect(backend.skillTarget!('app-1')).toBe(path.join(os.homedir(), '.shelf', 'apps', 'app-1', 'copilot', 'skills'));
    expect(backend.skillTarget!(undefined)).toBeUndefined();
    backend.dispose();
  });

  it('does NOT recreate the session when appId is already known at caps time', async () => {
    let newSessions = 0;
    const mock = createMockAcpAgent({ onNewSession: () => { newSessions += 1; } });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    // Capabilities initialization selects COPILOT_HOME from appId, so the
    // following turn reuses the session for the same appId.
    await backend.gatherCapabilities!('/tmp/project', undefined, undefined, undefined, 'app-1');
    expect(newSessions).toBe(1);
    await backend.query({ prompt: 'hi', cwd: '/tmp/project', appId: 'app-1' }, () => {});
    expect(newSessions).toBe(1);

    backend.dispose();
  });

  it('resumes persisted ACP state before capability discovery creates a new session', async () => {
    let newSessions = 0;
    const resume = vi.fn();
    let promptSessionId: string | undefined;
    const mock = createMockAcpAgent({
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      commandsOnResumeSession: [{ name: 'compact', description: 'Summarize conversation' }],
      onNewSession: () => { newSessions += 1; },
      onResumeSession: resume,
      onPrompt: (params) => { promptSessionId = (params as { sessionId?: string }).sessionId; },
    });
    const endpoint = { url: 'http://127.0.0.1:9999/mcp', headers: { Authorization: 'Bearer test-token' } };
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => endpoint });

    const caps = await backend.gatherCapabilities!(
      '/tmp/project',
      'shelf-session',
      { permissionMode: 'bypassPermissions' },
      undefined,
      'app-1',
      {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
    );

    expect(resume).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'persisted-acp-session',
      mcpServers: expect.arrayContaining([{
        name: 'shelf', type: 'http', url: endpoint.url,
        headers: [{ name: 'Authorization', value: endpoint.headers.Authorization }],
      }]),
    }));
    expect(newSessions).toBe(0);
    expect(caps.permissionControl).toMatchObject({
      strategy: 'native',
      mode: { currentValue: COPILOT_AGENT_MODE_ID },
      permission: { currentValue: 'off' },
    });
    expect(caps.slashCommands).toEqual([
      { name: 'compact', description: 'Summarize conversation' },
      { name: 'clear', description: 'Clear conversation context' },
    ]);
    await backend.query({
      prompt: 'continue the restored conversation',
      cwd: '/tmp/project',
      appId: 'app-1',
      restoreContext: {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
    }, () => {});
    expect(promptSessionId).toBe('persisted-acp-session');
    expect(newSessions).toBe(0);
    backend.dispose();
  });

  it('publishes the native session pointer when capability discovery starts a fresh session', async () => {
    let newSessions = 0;
    let promptSessionId: string | undefined;
    const mock = createMockAcpAgent({
      sessionId: 'fresh-acp-session',
      onNewSession: () => { newSessions += 1; },
      onPrompt: (params) => { promptSessionId = (params as { sessionId?: string }).sessionId; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    await backend.gatherCapabilities!('/tmp/project', 'shelf-session', undefined, undefined, 'app-1');
    await backend.query({ prompt: 'first prompt', cwd: '/tmp/project', appId: 'app-1' }, () => {});

    expect(newSessions).toBe(1);
    expect(promptSessionId).toBe('fresh-acp-session');
    expect(sessionOut).toContainEqual({
      type: 'context_patch',
      patch: { lastSdkSessionId: 'fresh-acp-session' },
    });
    backend.dispose();
  });

  it('fails loud without starting a replacement session when resume is rejected', async () => {
    let newSessions = 0;
    const mock = createMockAcpAgent({
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      resumeSessionError: 'resume transport failed',
      onNewSession: () => { newSessions += 1; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    await expect(backend.gatherCapabilities!(
      '/tmp/project',
      'shelf-session',
      undefined,
      undefined,
      'app-1',
      {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
    )).rejects.toThrow('resume transport failed');
    expect(newSessions).toBe(0);
    backend.dispose();
  });

  it.each([false, true])('handles missing persisted sessions (require original: %s)', async restoreConversation => {
    let newSessions = 0;
    const mock = createMockAcpAgent({
      sessionId: 'fresh-acp-session',
      loadSessionError: 'Resource not found: Session persisted-acp-session not found',
      onNewSession: () => { newSessions += 1; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    const caps = backend.gatherCapabilities!(
      '/tmp/project',
      'shelf-session',
      undefined,
      undefined,
      'app-1',
      {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
      undefined, undefined, restoreConversation,
    );

    if (restoreConversation) {
      await expect(caps).rejects.toThrow('not found');
      expect(newSessions).toBe(0);
      expect(sessionOut.some(message => message.type === 'context_patch')).toBe(false);
      backend.dispose();
      return;
    }
    await expect(caps).resolves.toMatchObject({ permissionControl: { strategy: 'native' } });

    expect(newSessions).toBe(1);
    expect(sessionOut).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: null } });
    expect(sessionOut).toContainEqual({ type: 'context_patch', patch: { lastSdkSessionId: 'fresh-acp-session' } });
    expect(sessionOut).toContainEqual(expect.objectContaining({
      type: 'message',
      msgType: 'system',
      content: 'Previous Copilot session was unavailable; started a new session.',
    }));
    backend.dispose();
  });

  it('reapplies saved config to a replacement session without publishing intermediate capabilities', async () => {
    let liveConfig = COPILOT_CONFIG;
    const setConfigCalls: Array<{ configId?: string; value?: string }> = [];
    const mock = createMockAcpAgent({
      sessionId: 'fresh-acp-session',
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      loadSessionError: 'Resource not found: Session persisted-acp-session not found',
      get configOptionsOnSetConfigOption() { return liveConfig; },
      onSetConfigOption: (params) => {
        const call = params as { configId?: string; value?: string };
        setConfigCalls.push(call);
        if (call.configId && call.value) {
          liveConfig = withConfigSelection(liveConfig, call.configId, call.value);
        }
      },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    const caps = await backend.gatherCapabilities!(
      '/tmp/project',
      'shelf-session',
      { model: 'gpt-5.4', effort: 'high', nativePermission: 'on' },
      undefined,
      'app-1',
      {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
    );

    expect(setConfigCalls).toEqual([
      expect.objectContaining({ configId: 'model', value: 'gpt-5.4' }),
      expect.objectContaining({ configId: 'reasoning_effort', value: 'high' }),
      expect.objectContaining({ configId: 'allow_all', value: 'on' }),
    ]);
    expect(caps).toMatchObject({
      currentModel: 'gpt-5.4',
      currentEffort: 'high',
      permissionControl: {
        strategy: 'native',
        permission: { currentValue: 'on' },
      },
    });
    expect(sessionOut).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
    expect(sessionOut).toContainEqual(expect.objectContaining({
      type: 'message',
      msgType: 'system',
      content: 'Previous Copilot session was unavailable; started a new session.',
    }));
    backend.dispose();
  });

  it('reapplies saved config after a successful resume without publishing intermediate capabilities', async () => {
    let liveConfig = COPILOT_CONFIG;
    const setConfigCalls: Array<{ configId?: string; value?: string }> = [];
    const mock = createMockAcpAgent({
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      get configOptionsOnSetConfigOption() { return liveConfig; },
      onSetConfigOption: (params) => {
        const call = params as { configId?: string; value?: string };
        setConfigCalls.push(call);
        if (call.configId && call.value) {
          liveConfig = withConfigSelection(liveConfig, call.configId, call.value);
        }
      },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    const caps = await backend.gatherCapabilities!(
      '/tmp/project',
      'shelf-session',
      { model: 'gpt-5.4', effort: 'high', nativePermission: 'on' },
      undefined,
      'app-1',
      {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
    );

    expect(setConfigCalls.map(({ configId, value }) => ({ configId, value }))).toEqual([
      { configId: 'model', value: 'gpt-5.4' },
      { configId: 'reasoning_effort', value: 'high' },
      { configId: 'allow_all', value: 'on' },
    ]);
    expect(caps).toMatchObject({
      currentModel: 'gpt-5.4',
      currentEffort: 'high',
      permissionControl: {
        strategy: 'native',
        permission: { currentValue: 'on' },
      },
    });
    expect(sessionOut).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
    expect(sessionOut).not.toContainEqual(expect.objectContaining({
      type: 'message',
      content: 'Previous Copilot session was unavailable; started a new session.',
    }));
    backend.dispose();
  });

  it('applies matching saved perf once after resume before returning capabilities', async () => {
    const setModes: Array<{ modeId?: string }> = [];
    const setConfigs: Array<{ configId?: string; value?: string }> = [];
    const mock = createMockAcpAgent({
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      onSetMode: (params) => setModes.push(params as { modeId?: string }),
      onSetConfigOption: (params) => setConfigs.push(params as { configId?: string; value?: string }),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const intent = {
      model: 'claude-sonnet-5',
      effort: 'medium',
      nativeMode: COPILOT_AGENT_MODE_ID,
      nativePermission: 'off',
    };
    const restoreContext = {
      sessionId: 'shelf-session',
      provider: 'copilot' as const,
      updatedAt: 1,
      lastSdkSessionId: 'persisted-acp-session',
    };

    const first = await backend.gatherCapabilities!(
      '/tmp/project', 'shelf-session', intent, undefined, 'app-1', restoreContext,
    );
    const second = await backend.gatherCapabilities!(
      '/tmp/project', 'shelf-session', intent, undefined, 'app-1', restoreContext,
    );

    expect(setModes).toEqual([
      expect.objectContaining({ modeId: COPILOT_AGENT_MODE_ID }),
    ]);
    expect(setConfigs.map(({ configId, value }) => ({ configId, value }))).toEqual([
      { configId: 'model', value: 'claude-sonnet-5' },
      { configId: 'reasoning_effort', value: 'medium' },
      { configId: 'allow_all', value: 'off' },
    ]);
    expect(first).toMatchObject({
      currentModel: 'claude-sonnet-5',
      currentEffort: 'medium',
      permissionControl: {
        strategy: 'native',
        mode: { currentValue: COPILOT_AGENT_MODE_ID },
        permission: { currentValue: 'off' },
      },
    });
    expect(second).toMatchObject(first);
    backend.dispose();
  });

  it('applies matching saved perf again only after replacing the live session', async () => {
    const setConfigs: Array<{ configId?: string; value?: string }> = [];
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      onSetConfigOption: (params) => setConfigs.push(params as { configId?: string; value?: string }),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const intent = { nativePermission: 'off' };

    await backend.gatherCapabilities!('/tmp/project-a', undefined, intent, undefined, 'app-1');
    await backend.gatherCapabilities!('/tmp/project-a', undefined, intent, undefined, 'app-1');
    await backend.gatherCapabilities!('/tmp/project-b', undefined, intent, undefined, 'app-1');

    expect(setConfigs.map(({ configId, value }) => ({ configId, value }))).toEqual([
      { configId: 'allow_all', value: 'off' },
      { configId: 'allow_all', value: 'off' },
    ]);
    backend.dispose();
  });

  it('retries initial perf apply after a setter rejection', async () => {
    let remainingFailures = 1;
    const setConfigs: Array<{ configId?: string; value?: string }> = [];
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      get setConfigOptionError() {
        if (remainingFailures === 0) return undefined;
        remainingFailures -= 1;
        return 'provider rejected initial permission';
      },
      onSetConfigOption: (params) => setConfigs.push(params as { configId?: string; value?: string }),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const intent = { nativePermission: 'off' };

    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, intent,
    )).rejects.toThrow();
    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, intent,
    )).resolves.toMatchObject({
      permissionControl: { permission: { currentValue: 'off' } },
    });

    expect(setConfigs).toHaveLength(2);
    backend.dispose();
  });

  it('rejects a stale saved selection before applying any warm-up config', async () => {
    const setConfigCalls: unknown[] = [];
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      onSetConfigOption: (params) => setConfigCalls.push(params),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, { model: 'retired-model' },
    )).rejects.toMatchObject({
      message: 'Copilot did not advertise saved model value \"retired-model\"',
      recovery: { kind: 'clear_saved_pref', key: 'model', savedValue: 'retired-model', label: 'model' },
    });

    expect(setConfigCalls).toEqual([]);
    expect(sessionOut).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
    backend.dispose();
  });

  it('can retry without saved model on the same restored session', async () => {
    const calls: unknown[] = [];
    const mock = createMockAcpAgent({
      agentCapabilities: { sessionCapabilities: { resume: {} } },
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      onSetConfigOption: (params) => calls.push(params),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const restore = { sessionId: 'shelf-session', provider: 'copilot' as const, updatedAt: 1, lastSdkSessionId: 'persisted-acp-session' };
    await expect(backend.gatherCapabilities!(
      '/tmp/project', 'shelf-session', { model: 'retired-model' }, undefined, 'app-1', restore,
    )).rejects.toMatchObject({ recovery: { key: 'model', savedValue: 'retired-model' } });
    const caps = await backend.gatherCapabilities!(
      '/tmp/project', 'shelf-session', {}, undefined, 'app-1', restore,
    );
    expect(caps.currentModel).toBe('claude-sonnet-5');
    expect(calls).toEqual([]);
    backend.dispose();
  });

  it('offers effort recovery for an unavailable effort', async () => {
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, { effort: 'retired-effort' },
    )).rejects.toMatchObject({ recovery: { kind: 'clear_saved_pref', key: 'effort', savedValue: 'retired-effort' } });
    backend.dispose();
  });

  it.each(['nativeMode', 'nativePermission'] as const)('recovers invalid %s by reinitializing with that parameter omitted', async key => {
    const calls: unknown[] = [];
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG,
      onSetConfigOption: params => calls.push(params) });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    await expect(backend.gatherCapabilities!('/tmp/project', undefined, { [key]: 'retired' }))
      .rejects.toMatchObject({ recovery: { kind: 'clear_saved_pref', key, savedValue: 'retired' } });
    await expect(backend.gatherCapabilities!('/tmp/project', undefined, {})).resolves.toBeDefined();
    expect(calls).toEqual([]);
    backend.dispose();
  });

  it('rejects a warm-up setter failure without publishing capabilities or auth fallback', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      setConfigOptionError: 'provider rejected saved model',
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, { model: 'gpt-5.4' },
    )).rejects.toThrow();

    expect(sessionOut).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
    backend.dispose();
  });

  it('rejects a mismatched warm-up config snapshot without publishing capabilities', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      // Return the unchanged provider snapshot after accepting the request.
      configOptionsOnSetConfigOption: COPILOT_CONFIG,
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));

    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, { effort: 'high' },
    )).rejects.toThrow('confirmed effort "medium" instead of "high"');

    expect(sessionOut).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
    backend.dispose();
  });

  it('loads legacy Copilot sessions without replaying duplicate conversation content', async () => {
    let loadedSessionId: string | undefined;
    let resumeRequests = 0;
    let newSessions = 0;
    let promptSessionId: string | undefined;
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      updatesOnLoadSession: [
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old replayed answer' }, messageId: 'old-1' },
        {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'compact', description: 'Summarize conversation' }],
        },
      ],
      onLoadSession: (params) => { loadedSessionId = (params as { sessionId?: string }).sessionId; },
      onResumeSession: () => { resumeRequests += 1; },
      onNewSession: () => { newSessions += 1; },
      onPrompt: (params) => { promptSessionId = (params as { sessionId?: string }).sessionId; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionOut: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionOut.push(message));
    const restoreContext = {
      sessionId: 'shelf-session',
      provider: 'copilot' as const,
      updatedAt: 1,
      lastSdkSessionId: 'persisted-acp-session',
    };

    const caps = await backend.gatherCapabilities!(
      '/tmp/project', 'shelf-session', undefined, undefined, 'app-1', restoreContext,
    );
    await backend.query({
      prompt: 'continue after load', cwd: '/tmp/project', appId: 'app-1', restoreContext,
    }, () => {});

    expect(loadedSessionId).toBe('persisted-acp-session');
    expect(resumeRequests).toBe(0);
    expect(newSessions).toBe(0);
    expect(promptSessionId).toBe('persisted-acp-session');
    expect(sessionOut).not.toContainEqual(expect.objectContaining({ type: 'stream', content: 'old replayed answer' }));
    expect(caps.slashCommands).toEqual([
      { name: 'compact', description: 'Summarize conversation' },
      { name: 'clear', description: 'Clear conversation context' },
    ]);
    expect(caps.permissionControl).toMatchObject({
      strategy: 'native',
      mode: { currentValue: COPILOT_AGENT_MODE_ID },
      permission: { currentValue: 'off' },
    });
    backend.dispose();
  });

  it('fails before resume when Copilot advertises neither stable nor legacy session restore support', async () => {
    let resumeRequests = 0;
    let newSessions = 0;
    const mock = createMockAcpAgent({
      agentCapabilities: {},
      onResumeSession: () => { resumeRequests += 1; },
      onNewSession: () => { newSessions += 1; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    await expect(backend.gatherCapabilities!(
      '/tmp/project',
      'shelf-session',
      undefined,
      undefined,
      'app-1',
      {
        sessionId: 'shelf-session',
        provider: 'copilot',
        updatedAt: 1,
        lastSdkSessionId: 'persisted-acp-session',
      },
    )).rejects.toThrow('does not advertise session restore support');
    expect(resumeRequests).toBe(0);
    expect(newSessions).toBe(0);
    backend.dispose();
  });

  it('respawns the CONNECTION when appId changes (COPILOT_HOME is fixed at spawn)', async () => {
    // Fresh mock per spawn — a respawn = a brand-new connection, so we count
    // openAgent calls (process spawns), not session/new. COPILOT_HOME is process
    // env, so a different appId REQUIRES a new process, not just a new session.
    let spawns = 0;
    const openAgent = () => { spawns += 1; return { target: createMockAcpAgent() }; };
    const backend = createCopilotBackend({ openAgent, getShelfMcp: async () => null });

    // Legacy path: caps with NO appId → spawn 1 (default COPILOT_HOME).
    await backend.gatherCapabilities!('/tmp/project');
    expect(spawns).toBe(1);
    // First turn learns appId → respawn so the process gets the per-app COPILOT_HOME.
    await backend.query({ prompt: 'hi', cwd: '/tmp/project', appId: 'app-1' }, () => {});
    expect(spawns).toBe(2);
    // Same appId → reuse, no further respawn.
    await backend.query({ prompt: 'again', cwd: '/tmp/project', appId: 'app-1' }, () => {});
    expect(spawns).toBe(2);

    backend.dispose();
  });

  it('applies a model config-edit via session/set_config_option + acks', async () => {
    let setConfig: { configId?: string; value?: string } | undefined;
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES, configOptions: COPILOT_CONFIG,
      onSetConfigOption: (p) => { setConfig = p as typeof setConfig; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const out: OutgoingMessage[] = [];
    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'model', value: 'gpt-5.4' } },
      (m) => out.push(m),
    );

    // Applied through ACP with the right option id + value.
    expect(setConfig?.configId).toBe('model');
    expect(setConfig?.value).toBe('gpt-5.4');
    // Updated capabilities + an ack divider, then idle.
    expect(out.some((m) => m.type === 'capabilities')).toBe(true);
    expect(out.some((m) => m.type === 'message' && m.msgType === 'system')).toBe(true);
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });

    backend.dispose();
  });

  it('does not publish confirmed capabilities when a config edit fails', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      setConfigOptionError: 'provider rejected model',
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];

    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'model', value: 'gpt-5.4' } },
      (message) => out.push(message),
    );

    expect(out).toContainEqual(expect.objectContaining({
      type: 'message',
      msgType: 'error',
      content: expect.stringContaining('Failed to set model'),
    }));
    expect(out).not.toContainEqual(expect.objectContaining({ type: 'capabilities' }));
    expect(out).not.toContainEqual(expect.objectContaining({ type: 'message', msgType: 'system' }));
    backend.dispose();
  });

  it.each([true, false])('requires confirmation of worker permission on initialization (confirmed=%s)', async confirmed => {
    const setConfig = vi.fn();
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES, configOptions: COPILOT_CONFIG,
      configOptionsOnSetConfigOption: confirmed ? withConfigSelection(COPILOT_CONFIG, 'allow_all', 'on') : COPILOT_CONFIG,
      onSetConfigOption: setConfig,
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    try {
      const caps = backend.gatherCapabilities!('/tmp/project', undefined, { nativePermission: 'off' },
        undefined, undefined, undefined, undefined, AUTOPILOT_WORKER_ROLE);
      if (confirmed) await expect(caps).resolves.toMatchObject({ permissionControl: { permission: { currentValue: 'on' } } });
      else await expect(caps).rejects.toThrow('did not confirm');
      expect(setConfig).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ configId: 'allow_all', value: 'on' }));
    } finally { backend.dispose(); }
  });

  it('applies native mode and permission edits through their independent ACP methods', async () => {
    let setMode: { modeId?: string } | undefined;
    let setConfig: { configId?: string; value?: string } | undefined;
    const permissionOn = COPILOT_CONFIG.map((option) => (
      option.id === 'allow_all' && option.type === 'select' ? { ...option, currentValue: 'on' } : option
    ));
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES, configOptions: COPILOT_CONFIG,
      configOptionsOnSetConfigOption: permissionOn,
      onSetMode: (p) => { setMode = p as typeof setMode; },
      updatesOnSetMode: [{ sessionUpdate: 'current_mode_update', currentModeId: COPILOT_AUTOPILOT_MODE_ID }],
      onSetConfigOption: (p) => { setConfig = p as typeof setConfig; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const out: OutgoingMessage[] = [];
    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'nativeMode', value: COPILOT_AUTOPILOT_MODE_ID } },
      (m) => out.push(m),
    );
    expect(setMode?.modeId).toBe(COPILOT_AUTOPILOT_MODE_ID);
    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'nativePermission', value: 'on' } },
      (m) => out.push(m),
    );
    expect(setConfig).toMatchObject({ configId: 'allow_all', value: 'on' });
    expect(out).toContainEqual(expect.objectContaining({
      type: 'capabilities',
      permissionControl: expect.objectContaining({
        permission: expect.objectContaining({ currentValue: 'on' }),
      }),
    }));
    expect(out.at(-1)).toEqual({ type: 'status', state: 'idle' });

    backend.dispose();
  });

  it('updates the reported native mode from Copilot config snapshots after set_mode', async () => {
    const agentMode = COPILOT_AGENT_MODE_ID;
    const autopilotMode = COPILOT_AUTOPILOT_MODE_ID;
    const modes = {
      currentModeId: agentMode,
      availableModes: [
        { id: agentMode, name: 'Agent' },
        { id: autopilotMode, name: 'Autopilot' },
      ],
    } as unknown as SessionModeState;
    const initialConfig = [{
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: agentMode,
      options: [
        { value: agentMode, name: 'Agent' },
        { value: autopilotMode, name: 'Autopilot' },
      ],
    }] as unknown as SessionConfigOption[];
    const autopilotConfig = initialConfig.map((option) => (
      option.type === 'select' ? { ...option, currentValue: autopilotMode } : option
    ));
    const mock = createMockAcpAgent({
      modes,
      configOptions: initialConfig,
      updatesOnSetMode: [{
        sessionUpdate: 'config_option_update',
        configOptions: autopilotConfig,
      }],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];

    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'nativeMode', value: autopilotMode } },
      (message) => out.push(message),
    );

    expect(out).toContainEqual(expect.objectContaining({
      type: 'capabilities',
      permissionControl: expect.objectContaining({
        mode: expect.objectContaining({ currentValue: autopilotMode }),
      }),
    }));
    backend.dispose();
  });

  it('confirms saved native mode from a notification emitted before set_mode responds', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      updatesOnSetMode: [{
        sessionUpdate: 'current_mode_update',
        currentModeId: COPILOT_AUTOPILOT_MODE_ID,
      }],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const caps = await backend.gatherCapabilities!(
      '/tmp/project', undefined, { nativeMode: COPILOT_AUTOPILOT_MODE_ID },
    );

    expect(caps.permissionControl).toMatchObject({
      strategy: 'native',
      mode: { currentValue: COPILOT_AUTOPILOT_MODE_ID },
    });
    backend.dispose();
  });

  it('confirms saved native mode from a mode-bearing config snapshot', async () => {
    const configWithMode = [...COPILOT_CONFIG, COPILOT_MODE_CONFIG];
    const confirmedConfig = withConfigSelection(configWithMode, 'mode', COPILOT_PLAN_MODE_ID);
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: configWithMode,
      updatesOnSetMode: [{
        sessionUpdate: 'config_option_update',
        configOptions: confirmedConfig,
      }],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const caps = await backend.gatherCapabilities!(
      '/tmp/project', undefined, { nativeMode: COPILOT_PLAN_MODE_ID },
    );

    expect(caps.permissionControl).toMatchObject({
      strategy: 'native',
      mode: { currentValue: COPILOT_PLAN_MODE_ID },
    });
    backend.dispose();
  });

  it('rejects a conflicting authoritative native mode update', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      updatesOnSetMode: [{
        sessionUpdate: 'current_mode_update',
        currentModeId: COPILOT_PLAN_MODE_ID,
      }],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, { nativeMode: COPILOT_AUTOPILOT_MODE_ID },
    )).rejects.toThrow(/native mode/);
    backend.dispose();
  });

  it('keeps native mode reconciliation pending until session teardown rejects it', async () => {
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    let settled = false;

    const gathering = backend.gatherCapabilities!(
      '/tmp/project', undefined, { nativeMode: COPILOT_AUTOPILOT_MODE_ID },
    ).finally(() => { settled = true; });
    const rejection = expect(gathering).rejects.toThrow(/session.*closed|connection.*closed/i);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    backend.reconnect!();
    await rejection;
    backend.dispose();
  });

  it('fails native mode reconciliation after its bounded confirmation timeout', async () => {
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG });
    const backend = createCopilotBackend({
      openAgent: () => ({ target: mock }),
      getShelfMcp: async () => null,
      modeConfirmationTimeoutMs: 10,
    });

    await expect(backend.gatherCapabilities!(
      '/tmp/project', undefined, { nativeMode: COPILOT_AUTOPILOT_MODE_ID },
    )).rejects.toThrow(/within 10ms/);
    backend.dispose();
  });

  it('replaces displayed native state from slash-driven ACP updates', async () => {
    const permissionOn = COPILOT_CONFIG.map((option) => (
      option.id === 'allow_all' && option.type === 'select' ? { ...option, currentValue: 'on' } : option
    ));
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      updatesOnPrompt: [
        { sessionUpdate: 'current_mode_update', currentModeId: COPILOT_PLAN_MODE_ID },
        { sessionUpdate: 'config_option_update', configOptions: permissionOn },
      ],
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const sessionEvents: OutgoingMessage[] = [];
    backend.bindSessionSend!((message) => sessionEvents.push(message));

    await backend.query({ prompt: '/allow-all', cwd: '/tmp/project' }, () => {});

    expect(sessionEvents.at(-1)).toMatchObject({
      type: 'capabilities',
      permissionControl: {
        strategy: 'native',
        mode: { currentValue: COPILOT_PLAN_MODE_ID },
        permission: { currentValue: 'on' },
      },
    });
    backend.dispose();
  });

  it('omits an unadvertised native permission control without restoring a Shelf fallback', async () => {
    const configWithoutPermission = COPILOT_CONFIG.filter((option) => option.id !== 'allow_all');
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: configWithoutPermission });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const caps = await backend.gatherCapabilities!('/tmp/project');

    expect(caps.permissionModes).toEqual([]);
    expect(caps.permissionControl).toMatchObject({ strategy: 'native', mode: { currentValue: COPILOT_AGENT_MODE_ID } });
    expect(caps.permissionControl).not.toHaveProperty('permission');
    expect(backend).not.toHaveProperty('setPermissionMode');
    backend.dispose();
  });

  it('keeps provider truth when enterprise policy rejects allow_all', async () => {
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      setConfigOptionError: 'allow_all is disabled by enterprise policy',
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    const out: OutgoingMessage[] = [];

    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'nativePermission', value: 'on' } },
      (message) => out.push(message),
    );

    expect(out).toContainEqual(expect.objectContaining({
      type: 'message',
      msgType: 'error',
      content: expect.stringContaining('Failed to set nativePermission'),
    }));
    expect(out).not.toContainEqual(expect.objectContaining({
      type: 'capabilities',
      permissionControl: expect.objectContaining({
        permission: expect.objectContaining({ currentValue: 'on' }),
      }),
    }));
    backend.dispose();
  });

  it.each([
    { kind: 'read', name: 'read_file', allowed: true },
    { kind: 'search', name: 'search', allowed: true },
    { kind: 'other', name: CONSULTATION_TOOL.SUBMIT, allowed: true },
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
    { kind: 'other', name: CONSULTATION_TOOL.CONSULT, allowed: false },
  ] as const)('decides $name without prompting in a consultant session', async ({ kind, name, allowed }) => {
    const outcome = vi.fn();
    const getShelfMcp = vi.fn(async () => null);
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: withConfigSelection(COPILOT_CONFIG, 'allow_all', 'on'),
      configOptionsOnSetConfigOption: COPILOT_CONFIG,
      updatesOnSetMode: [{ sessionUpdate: 'current_mode_update', currentModeId: COPILOT_PLAN_MODE_ID }],
      requestPermissionOnPrompt: { toolCallId: 'call', name, kind, options: PERMISSION_OPTIONS },
      onPermissionOutcome: outcome,
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp });
    try {
      const caps = await backend.gatherCapabilities!('/tmp/project', undefined, { nativeMode: COPILOT_AUTOPILOT_MODE_ID, nativePermission: 'on' },
        undefined, undefined, undefined, undefined, CONSULTANT_ROLE);
      expect(caps.permissionControl).toMatchObject({
        mode: { currentValue: COPILOT_PLAN_MODE_ID }, permission: { currentValue: 'off' },
      });
      expect(getShelfMcp).toHaveBeenCalledExactlyOnceWith(CONSULTANT_ROLE);
      const messages: OutgoingMessage[] = [];
      await backend.query({ cwd: '/tmp/project', prompt: 'Review this project' }, message => messages.push(message));
      expect(outcome).toHaveBeenCalledExactlyOnceWith({ outcome: 'selected', optionId: allowed ? 'allow-once' : 'reject-once' });
      expect(messages).not.toContainEqual(expect.objectContaining({ type: 'permission_request' }));
    } finally { backend.dispose(); }
  });

  it('always bridges ACP permission requests instead of auto-approving from Shelf prefs', async () => {
    let outcome: RequestPermissionResponse['outcome'] | undefined;
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      configOptions: COPILOT_CONFIG,
      requestPermissionOnPrompt: {
        toolCallId: 'find-go-files',
        title: 'Find related Go files',
        options: PERMISSION_OPTIONS,
      },
      onPermissionOutcome: (value) => { outcome = value; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    await backend.gatherCapabilities!(
      '/tmp/project',
      undefined,
      { permissionMode: 'bypassPermissions' },
    );
    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: 'inspect another project', cwd: '/tmp/project' }, (message) => {
      out.push(message);
      if (message.type === 'permission_request') backend.resolvePermission!(message.toolUseId, true, undefined, 'once');
    });

    expect(outcome).toEqual({ outcome: 'selected', optionId: 'allow-once' });
    expect(out).toContainEqual(expect.objectContaining({ type: 'permission_request' }));

    backend.dispose();
  });

  it('continues bridging ACP permission requests in default mode', async () => {
    let outcome: RequestPermissionResponse['outcome'] | undefined;
    const mock = createMockAcpAgent({
      modes: COPILOT_MODES,
      requestPermissionOnPrompt: {
        toolCallId: 'write-file',
        title: 'Write file',
        options: PERMISSION_OPTIONS,
      },
      onPermissionOutcome: (value) => { outcome = value; },
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    const out: OutgoingMessage[] = [];
    await backend.query({ prompt: 'edit the file', cwd: '/tmp/project' }, (message) => {
      out.push(message);
      if (message.type === 'permission_request') {
        backend.resolvePermission!(message.toolUseId, true, undefined, 'once');
      }
    });

    expect(outcome).toEqual({ outcome: 'selected', optionId: 'allow-once' });
    expect(out).toContainEqual(expect.objectContaining({
      type: 'permission_request',
      toolUseId: 'write-file',
      toolName: 'Write file',
    }));

    backend.dispose();
  });

  it('no-ops a config-edit that re-picks the current value', async () => {
    const mock = createMockAcpAgent({ modes: COPILOT_MODES, configOptions: COPILOT_CONFIG });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });
    // Seed current model = claude-sonnet-5 via gatherCapabilities.
    await backend.gatherCapabilities!('/tmp/project');

    const out: OutgoingMessage[] = [];
    await backend.query(
      { prompt: '', cwd: '/tmp/project', configEdit: { key: 'model', value: 'claude-sonnet-5' } },
      (m) => out.push(m),
    );

    // No capabilities / ack (nothing changed) — only the terminal idle.
    expect(out.some((m) => m.type === 'capabilities')).toBe(false);
    expect(out).toEqual([{ type: 'status', state: 'idle' }]);

    backend.dispose();
  });

  it('sends the ACP initialize handshake BEFORE session/new', async () => {
    // Shared acp/ toolkit change: initialize must precede session/new (spec-correct;
    // codex-acp hard-rejects otherwise, copilot --acp tolerated its absence).
    const calls: string[] = [];
    const mock = createMockAcpAgent({
      onInitialize: () => calls.push('initialize'),
      onNewSession: () => calls.push('session/new'),
    });
    const backend = createCopilotBackend({ openAgent: () => ({ target: mock }), getShelfMcp: async () => null });

    await backend.gatherCapabilities!('/tmp/project');
    expect(calls).toEqual(['initialize', 'session/new']);

    backend.dispose();
  });

  it('unauthenticated caps carry an oauth authMethod (AuthPane Login button, Gap A)', async () => {
    // A caps probe that can't reach a session (here: the spawn throws) is treated
    // as unauthenticated. WITHOUT authMethod the AuthPane (gated on
    // authMethod.kind === 'oauth') renders no Login button, so login can't start.
    const backend = createCopilotBackend({
      openAgent: () => { throw new Error('spawn failed'); },
      getShelfMcp: async () => null,
    });

    const caps = await backend.gatherCapabilities!('/tmp/project');
    expect(caps.authRequired).toBe(true);
    expect((caps.authMethod as { kind?: string } | undefined)?.kind).toBe('oauth');

    backend.dispose();
  });

  it('reconnect() drops the live connection so the next turn respawns (post-login re-init, Gap C)', async () => {
    // Fresh mock per spawn — a respawn = a new process. reconnect() must drop
    // conn+child+session so the next turn re-reads the config-home credentials a
    // device-login just wrote (a running --acp process spawned pre-login won't).
    let spawns = 0;
    const openAgent = () => { spawns += 1; return { target: createMockAcpAgent() }; };
    const backend = createCopilotBackend({ openAgent, getShelfMcp: async () => null });

    await backend.query({ prompt: 'hi', cwd: '/tmp/project', appId: 'app-1' }, () => {});
    expect(spawns).toBe(1);
    // Same cwd+appId → normally reuses the process (no respawn).
    await backend.query({ prompt: 'again', cwd: '/tmp/project', appId: 'app-1' }, () => {});
    expect(spawns).toBe(1);
    // reconnect() drops the connection → the next turn respawns (fresh, authed).
    backend.reconnect!();
    await backend.query({ prompt: 'post-login', cwd: '/tmp/project', appId: 'app-1' }, () => {});
    expect(spawns).toBe(2);

    backend.dispose();
  });
});
