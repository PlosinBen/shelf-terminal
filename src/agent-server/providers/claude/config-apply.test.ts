import { NOTES_TOOL } from '@shared/markdown-note';
import { CONSULTANT_ROLE, CONSULTATION_TOOL } from '@shared/agent-consultation';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import type { OutgoingMessage } from '../types';
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
const modelInputs: any[] = [];
const sdkMessages: any[] = [];
let sdkModels: ModelInfo[] = [];
let effortCap: string | undefined;
let resumeError: Error | undefined;
let interruptError: Error | undefined;

const sdk = vi.hoisted(() => ({ query: vi.fn() }));
const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn,
}));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: sdk.query, tool: () => ({}), createSdkMcpServer: () => ({}),
}));
vi.mock('./auth-status', () => ({
  CLAUDE_CLI_AUTH_OUTCOME: { AUTHENTICATED: 'authenticated', UNAUTHENTICATED: 'unauthenticated', UNKNOWN: 'unknown' },
  probeClaudeCliAuth: async () => ({ outcome: 'authenticated' }),
}));
import { createClaudeBackend } from './index';

let backend: ReturnType<typeof createClaudeBackend>;
let skillListingBudgetFraction: number | undefined;
let readSettingsFails: boolean;
let settingsGate: Promise<void> | undefined;
let applyFlagSettings: ReturnType<typeof vi.fn>;
const sessions: Array<{ options: any; setModel: ReturnType<typeof vi.fn>; setPermissionMode: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
beforeEach(() => {
  modelInputs.length = 0;
  sdkMessages.length = 0;
  sdkModels = [];
  effortCap = undefined;
  resumeError = undefined;
  interruptError = undefined;
  skillListingBudgetFraction = undefined;
  readSettingsFails = false;
  settingsGate = undefined;
  sessions.length = 0;
  sdk.query.mockImplementation(({ prompt, options }) => {
    async function* messages() {
      if (typeof prompt === 'string') { yield { type: 'system', subtype: 'init', session_id: 'probe' }; return; }
      for await (const _user of prompt) {
        modelInputs.push(_user);
        yield { type: 'system', subtype: 'init', session_id: 'live-session' };
        yield* sdkMessages.splice(0);
        yield { type: 'result', subtype: 'success', session_id: 'live-session' };
      }
    }
    let appliedModel = 'default-model';
    let appliedEffort = 'low';
    let flagBudget: number | null = null;
    const query = Object.assign(messages(), {
      supportedModels: async () => sdkModels, supportedCommands: async () => [], mcpServerStatus: async () => [],
      initializationResult: async () => {
        if (resumeError && options.resume) throw resumeError;
        return { models: sdkModels, commands: [] };
      },
      getSettings: async () => {
        await settingsGate;
        if (readSettingsFails) throw new Error('Settings unavailable');
        return {
          applied: { model: appliedModel, effort: appliedEffort },
          effective: { skillListingBudgetFraction: flagBudget ?? skillListingBudgetFraction },
          sources: skillListingBudgetFraction === undefined
            ? []
            : [{ source: 'userSettings', settings: { skillListingBudgetFraction } }],
        };
      },
      applyFlagSettings: applyFlagSettings = vi.fn(async (settings: { effortLevel?: string; skillListingBudgetFraction?: number | null }) => {
        const { effortLevel } = settings;
        if (effortLevel) appliedEffort = effortCap ?? effortLevel;
        if (settings.skillListingBudgetFraction !== undefined) flagBudget = settings.skillListingBudgetFraction;
      }),
      setModel: vi.fn(async (model: string) => { appliedModel = sdkModels.find(row => row.value === model)?.resolvedModel ?? model; }),
      setPermissionMode: vi.fn(async () => {}), close: vi.fn(),
      interrupt: async () => { if (interruptError) throw interruptError; },
    });
    if (typeof prompt !== 'string') sessions.push({ options, ...query });
    return query;
  });
  backend = createClaudeBackend();
});
afterEach(() => backend.dispose());

it.each([undefined, 0.01, 0.04])('defaults the skill listing budget only when unset (%s)', async explicit => {
  skillListingBudgetFraction = explicit;
  await backend.query({ prompt: 'first', cwd: '/tmp' }, () => {});
  await backend.query({ prompt: 'second', cwd: '/tmp' }, () => {});
  expect(applyFlagSettings.mock.calls).toEqual(explicit === undefined ? [[{ skillListingBudgetFraction: 0.025 }]] : []);
  expect(modelInputs.map(input => input.message.content)).toEqual(['first', 'second']);
  expect(sessions[0].options.settingSources).toBeUndefined();
});

it('retains native behavior when the SDK cannot report the skill listing budget', async () => {
  readSettingsFails = true;
  await backend.query({ prompt: 'first', cwd: '/tmp' }, () => {});
  expect(applyFlagSettings).not.toHaveBeenCalled();
  expect(modelInputs[0].message.content).toBe('first');
});

it('yields the Shelf budget when a native setting appears during the session', async () => {
  await backend.query({ prompt: 'first', cwd: '/tmp' }, () => {});
  skillListingBudgetFraction = 0.01;
  await backend.query({ prompt: 'second', cwd: '/tmp' }, () => {});
  skillListingBudgetFraction = undefined;
  await backend.query({ prompt: 'third', cwd: '/tmp' }, () => {});
  expect(applyFlagSettings.mock.calls).toEqual([
    [{ skillListingBudgetFraction: 0.025 }],
    [{ skillListingBudgetFraction: null }],
    [{ skillListingBudgetFraction: 0.025 }],
  ]);
  expect(sessions).toHaveLength(1);
});

it('does not dispatch a prompt stopped while checking native skill settings', async () => {
  let release!: () => void;
  settingsGate = new Promise(resolve => { release = resolve; });
  const stopped = backend.query({ prompt: 'stop this', cwd: '/tmp' }, () => {});
  await backend.stop!();
  release();
  await stopped;
  await backend.query({ prompt: 'continue', cwd: '/tmp' }, () => {});
  expect(modelInputs.map(input => input.message.content)).toEqual(['continue']);
});

async function warm() {
  await backend.gatherCapabilities!('/tmp', undefined, { model: 'old', effort: 'low', permissionMode: 'default' });
  await backend.query({ prompt: 'first', cwd: '/tmp' }, () => {});
}

it('applies the worker edit mode to the restored SDK query before reporting readiness', async () => {
  await expect(backend.gatherCapabilities!('/tmp', undefined, { permissionMode: 'plan' },
    undefined, undefined, { sessionId: 'view', provider: 'claude', updatedAt: 0, lastSdkSessionId: 'saved' },
    undefined, AUTOPILOT_WORKER_ROLE)).resolves.toMatchObject({ authRequired: false, currentPermissionMode: 'acceptEdits' });
  expect(sessions[0].options).toMatchObject({ permissionMode: 'acceptEdits', resume: 'saved' });
  expect(sessions[0].setPermissionMode).toHaveBeenCalledExactlyOnceWith('acceptEdits');
  expect(modelInputs).toEqual([]);
});

it.each([false, true])('restores the original session before a config-first wake (resume failure: %s)', async fails => {
  if (fails) resumeError = new Error('Original Claude session unavailable');
  const wake = backend.gatherCapabilities!('/tmp', undefined, undefined, undefined, undefined,
    { sessionId: 'view', provider: 'claude', updatedAt: 0, lastSdkSessionId: 'saved' }, undefined, undefined, true);
  if (fails) {
    await expect(wake).rejects.toThrow('Original Claude session unavailable');
    expect(sessions[0].close).toHaveBeenCalledOnce();
  } else {
    await expect(wake).resolves.toMatchObject({ authRequired: false });
    await backend.configure!({ key: 'model', value: 'new' }, () => {});
    expect(sessions[0].setModel).toHaveBeenCalledExactlyOnceWith('new');
  }
  expect(sessions).toHaveLength(1);
  expect(sessions[0].options.resume).toBe('saved');
  expect(modelInputs).toHaveLength(0);
});

it('reattaches the original SDK session after interrupt forces it to retire', async () => {
  await warm();
  const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), exitCode: null, signalCode: null });
  spawn.mockReturnValueOnce(child);
  sessions[0].options.spawnClaudeCodeProcess({ command: 'claude', args: [] });
  interruptError = new Error('interrupt failed');
  const stopping = backend.stop();
  await vi.waitFor(() => expect(sessions[0].close).toHaveBeenCalledOnce());
  expect(backend.canHibernate!()).toBe(true);
  child.emit('exit', null, 'SIGTERM');
  await stopping;
  expect(backend.canHibernate!()).toBe(false);
  await backend.ensureConversation!();
  expect(backend.canHibernate!()).toBe(true);
  expect(sessions).toHaveLength(2);
  expect(sessions[1].options.resume).toBe('live-session');
  expect(modelInputs).toHaveLength(1);
  await backend.configure!({ key: 'model', value: 'new' }, () => {});
  expect(sessions[1].setModel).toHaveBeenCalledExactlyOnceWith('new');
});

it('confirms direct controls without timeline or execution side effects, including same-value no-op', async () => {
  await warm();
  const out: OutgoingMessage[] = [];
  expect(backend.configRequiresIdle!('model')).toBe(false);
  expect(backend.configRequiresIdle!('effort')).toBe(true);
  for (const value of ['new', 'new']) await backend.configure!({ key: 'model', value }, m => out.push(m));
  expect(out).toHaveLength(2);
  expect(out.every(m => m.type === 'capabilities')).toBe(true);
  expect(sessions[0].setModel).toHaveBeenCalledTimes(1);
});

it('does not interrupt running background tasks for effort, but permits it after task completion', async () => {
  sdkMessages.push({ type: 'system', subtype: 'task_started', task_id: 'config-task', description: 'Background work', task_type: 'local_bash', tool_use_id: 'config-tool' });
  await warm();
  await expect(backend.configure!({ key: 'effort', value: 'high' }, () => {})).rejects.toThrow('background work');
  expect(sessions[0].close).not.toHaveBeenCalled();
  sdkMessages.push({ type: 'system', subtype: 'task_notification', task_id: 'config-task', status: 'completed', summary: 'Done' });
  await backend.query({ prompt: 'observe completed task', cwd: '/tmp' }, () => {});
  await expect(backend.configure!({ key: 'effort', value: 'high' }, () => {})).resolves.toBeUndefined();
});

it('does not let a running response model overwrite a newer direct selection', async () => {
  sdkModels = [{ value: 'recommended', displayName: 'Recommended', description: '' }];
  await backend.gatherCapabilities!('/tmp', undefined, { model: 'old-custom' });
  let release!: (message: any) => void;
  sdkMessages.push(new Promise(resolve => { release = resolve; }));
  const out: OutgoingMessage[] = [];
  const run = backend.query({ prompt: 'running work', cwd: '/tmp' }, m => out.push(m));
  await vi.waitFor(() => expect(sessions).toHaveLength(1));
  await backend.configure!({ key: 'model', value: 'new-custom' }, m => out.push(m));
  release({ type: 'assistant', message: { model: 'old-resolved', content: [] } });
  await run;
  expect(out.filter(m => m.type === 'capabilities').at(-1)).toMatchObject({ currentModel: 'new-custom' });
});

it('reads the applied model alias and effort in the real child cwd before entering a model turn', async () => {
  sdkModels = [{ value: 'sonnet', displayName: 'Sonnet', description: '', resolvedModel: 'claude-sonnet', supportedEffortLevels: ['low', 'high'] }];
  const prefs = { model: 'sonnet', effort: 'high' };
  const options = await backend.queryPreferenceOptions!({ cwd: '/parent', signal: new AbortController().signal }, prefs);
  expect(options.effort).toMatchObject({ state: 'available', options: [{ value: 'low' }, { value: 'high' }] });
  expect(sessions[0].options).toMatchObject({ cwd: '/parent', persistSession: false, settingSources: [] });
  expect(sessions[0].close).toHaveBeenCalledOnce();
  const init = () => backend.gatherCapabilities!('/child', undefined, prefs, undefined, undefined, undefined, prefs);
  effortCap = 'low';
  await expect(init()).rejects.toMatchObject({ recovery: { key: 'effort', savedValue: 'high' } });
  effortCap = undefined;
  await expect(init()).resolves.toMatchObject({ currentModel: 'sonnet', currentEffort: 'high', confirmedPrefs: prefs });
  expect(sessions.slice(1).map(session => session.options.cwd)).toEqual(['/child', '/child']);
  expect(modelInputs).toHaveLength(0);
});

it('routes ordinary input and config slashes to their respective SDK entry points', async () => {
  const built = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'original' });
  if (!built.ok) throw new Error(built.error);
  await backend.query({ prompt: built.message.content, inputMessage: built.message, cwd: '/tmp' }, () => {});
  expect(modelInputs.at(-1).message.content).toBe('original');
  expect(built.message.content).toBe('original');
  const count = modelInputs.length;
  await backend.query({ prompt: '  /model new  ', inputMessage: { ...built.message, content: '  /model new  ' }, cwd: '/tmp' }, () => {});
  expect(sessions[0].setModel).toHaveBeenCalledWith('new');
  expect(modelInputs).toHaveLength(count);
});

it('applies live model edits to the SDK before reporting success', async () => {
  await warm();
  let release!: () => void;
  sessions[0].setModel.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  const out: OutgoingMessage[] = [];
  const edit = backend.query({ prompt: '', cwd: '/tmp', configEdit: { key: 'model', value: 'new' } }, m => out.push(m));
  await vi.waitFor(() => expect(sessions[0].setModel).toHaveBeenCalledWith('new'));
  expect(out.some(m => m.type === 'capabilities')).toBe(false);
  release();
  await edit;
  expect(out).toContainEqual(expect.objectContaining({ type: 'capabilities', currentModel: 'new' }));
});

it('does not report or save rejected model edits', async () => {
  await warm();
  sessions[0].setModel.mockRejectedValueOnce(new Error('model rejected'));
  const out: OutgoingMessage[] = [];
  await expect(backend.query({ prompt: '/model new', cwd: '/tmp' }, m => out.push(m))).rejects.toThrow('model rejected');
  expect(out.some(m => m.type === 'capabilities')).toBe(false);
  const caps = await backend.gatherCapabilities!('/tmp');
  expect(caps.currentModel).toBe('old');
});

it('rebuilds the live session with the new effort and preserves resume', async () => {
  await warm();
  await backend.query({ prompt: '/effort high', cwd: '/tmp' }, () => {});
  await backend.query({ prompt: 'next', cwd: '/tmp' }, () => {});
  expect(sessions).toHaveLength(2);
  expect(sessions[0].close).toHaveBeenCalledTimes(1);
  expect(sessions[1].options).toMatchObject({ effort: 'high', model: 'old', resume: 'live-session' });
});

it('applies live permission edits and seeds bypass behavior without per-message prefs', async () => {
  await warm();
  await backend.query({ prompt: '', cwd: '/tmp', configEdit: { key: 'permissionMode', value: 'plan' } }, () => {});
  expect(sessions[0].setPermissionMode).toHaveBeenCalledWith('plan');
  await backend.query({ prompt: '/permission bypassPermissions', cwd: '/tmp' }, () => {});
  expect(sessions[0].setPermissionMode).toHaveBeenLastCalledWith('default');
  await expect(sessions[0].options.canUseTool('Read', {}, { toolUseID: 'read' })).resolves.toMatchObject({ behavior: 'allow' });
});

it('initializes bypass before creating the first SDK session', async () => {
  await backend.gatherCapabilities!('/tmp', undefined, { permissionMode: 'bypassPermissions' });
  await backend.query({ prompt: 'first', cwd: '/tmp' }, () => {});
  expect(sessions[0].options.permissionMode).toBe('default');
  await expect(sessions[0].options.canUseTool('Read', {}, { toolUseID: 'read' })).resolves.toMatchObject({ behavior: 'allow' });
});


it('forwards restrictive permission hints and rejects a forbidden session grant', async () => {
  const out: OutgoingMessage[] = [];
  await backend.query({ prompt: 'first', cwd: '/tmp' }, m => out.push(m));
  const answer = sessions[0].options.canUseTool('Write', {}, {
    toolUseID: 'restricted', defaultToNo: true, suppressAlwaysAllowRule: true,
  });
  expect(out.at(-1)).toMatchObject({
    type: 'permission_request', constraints: { defaultToDeny: true, allowSession: false },
  });
  backend.resolvePermission!('restricted', true, undefined, 'session');
  await expect(answer).resolves.toMatchObject({ behavior: 'deny' });
});

it('allows an explicit once grant under restrictive hints', async () => {
  await warm();
  const answer = sessions[0].options.canUseTool('Write', {}, {
    toolUseID: 'once', defaultToNo: true, suppressAlwaysAllowRule: true,
  });
  backend.resolvePermission!('once', true, undefined, 'once');
  await expect(answer).resolves.toEqual({ behavior: 'allow', updatedInput: {} });
});


it('retains session approval when the SDK does not forbid it', async () => {
  await warm();
  const answer = sessions[0].options.canUseTool('Write', {}, { toolUseID: 'session' });
  backend.resolvePermission!('session', true, undefined, 'session');
  await expect(answer).resolves.toMatchObject({ behavior: 'allow', updatedPermissions: [
    { type: 'addRules', destination: 'session', behavior: 'allow', rules: [{ toolName: 'Write' }] },
  ] });
});

it('locks Claude consultant tools and resolves all permission requests without prompting', async () => {
  const out: OutgoingMessage[] = [];
  await backend.gatherCapabilities!('/tmp', undefined, { permissionMode: 'bypassPermissions' },
    undefined, undefined, undefined, undefined, CONSULTANT_ROLE);
  await backend.query({ cwd: '/tmp', prompt: 'review' }, message => out.push(message));
  const { options } = sessions[0];
  expect(options).toMatchObject({
    permissionMode: 'plan', strictMcpConfig: true, persistSession: false, tools: ['Read', 'Glob', 'Grep', 'LS'],
  });
  const shelfTools = [NOTES_TOOL.LIST, NOTES_TOOL.GET, CONSULTATION_TOOL.SUBMIT].map(name => `mcp__shelf__${name}`);
  expect(options.allowedTools).toEqual(shelfTools);
  for (const tool of ['Read', 'Glob', 'Grep', ...shelfTools]) {
    await expect(options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: tool })).resolves.toEqual({});
    await expect(options.canUseTool(tool, {}, {})).resolves.toMatchObject({ behavior: 'allow' });
  }
  for (const tool of ['Bash', 'Write', 'Edit', 'ExitPlanMode', 'AskUserQuestion', 'mcp__shelf__browser_open', `mcp__shelf__${NOTES_TOOL.UPDATE}`, `mcp__external__${NOTES_TOOL.GET}`]) {
    await expect(options.canUseTool(tool, {}, {})).resolves.toMatchObject({ behavior: 'deny' });
    await expect(options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: tool }))
      .resolves.toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  }
  await expect(backend.configure!({ key: 'permissionMode', value: 'default' }, () => {})).rejects.toThrow('locked');
  expect(out).not.toContainEqual(expect.objectContaining({ type: 'permission_request' }));
  expect(out).not.toContainEqual(expect.objectContaining({ type: 'picker_request' }));
});
