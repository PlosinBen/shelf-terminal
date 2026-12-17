import type { AgentSessionRole } from '@shared/agent-consultation';
// SHELF_TEST_MODE only: real adapter and ACP SDK, no CLI or account access.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { agent, type McpServer, type SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { EnvMap } from '@shared/project-env';
import { SHELF_MCP_SERVER_NAME } from '@shared/mcp';
import { DELEGATION } from '@shared/agent-delegation';
import { BOARD_TOOL } from '@shared/agent-message-board';
import type { ShelfMcpEndpoint } from '@shared/shelf-mcp';
import { createAntigravityBackend } from './index';
import { ANTIGRAVITY } from '@shared/antigravity';
import { antigravitySkillsManifest } from './runtime';
import { ANTIGRAVITY_TEST_GATE as GATE, ANTIGRAVITY_TEST_MCP, ANTIGRAVITY_TEST_QUOTA, ANTIGRAVITY_TEST_MANUAL_LOGIN as MANUAL } from './test-fixture';
import { ANTIGRAVITY_TEST_STREAM as STREAM } from './test-fixture';
import { ANTIGRAVITY_TEST_PLAN_PROMPT } from './test-fixture';
import { UPDATE_STEPS_TITLE } from './plan';

const FIXTURE_SKILL = 'my-skill';

async function waitForFixtureFile(cwd: string, name: string) {
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync(path.join(cwd, name))) {
    if (Date.now() >= deadline) throw new Error(`Fixture timed out waiting for ${name}`);
    await delay(20);
  }
}

export function createAntigravityTestBackend(getShelfMcp: (role?: AgentSessionRole) => Promise<ShelfMcpEndpoint | null>, projectEnv: EnvMap) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-renderer-'));
  const manual = projectEnv[MANUAL.ENV] === '1';
  let manualSignedIn = false;
  if (projectEnv[ANTIGRAVITY_TEST_QUOTA.SIGNED_IN_ENV] === '1') {
    fs.writeFileSync(path.join(root, 'personal-sign-in.json'), JSON.stringify({ method: ANTIGRAVITY.authMethod }));
  }
  let cancel: (() => void) | undefined;
  let promptCount = 0;
  let sessionId = '';
  let sessionCount = 0;
  let skillFile: string | undefined;
  let sessionCwd: string;
  // Model documented discovery order for these two test sources only.
  function discoverSkill(cwd: string) {
    const manifest = JSON.parse(fs.readFileSync(antigravitySkillsManifest(root), 'utf8')) as { entries: { path: string }[] };
    return [path.join(cwd, '.agents', 'skills'), ...manifest.entries.map(entry => entry.path)]
      .map(source => path.join(source, FIXTURE_SKILL, 'SKILL.md')).find(file => fs.existsSync(file));
  }
  function commands(cwd: string) {
    skillFile = discoverSkill(cwd);
    return [{ name: 'fixture-help', description: 'Show fixture help' }, ...(skillFile
      ? [{ name: FIXTURE_SKILL, description: fs.readFileSync(skillFile, 'utf8').match(/^description: (.+)$/m)?.[1] }]
      : [])];
  }
  let shelfMcp: Extract<McpServer, { type: 'http' }> | undefined;
  let customMcp: Extract<McpServer, { command: string }> | undefined;
  const captureMcp = (servers: McpServer[]) => {
    shelfMcp = servers.find((server): server is Extract<McpServer, { type: 'http' }> =>
      'type' in server && server.type === 'http' && server.name === SHELF_MCP_SERVER_NAME);
    customMcp = servers.find((server): server is Extract<McpServer, { command: string }> =>
      'command' in server && server.name === ANTIGRAVITY_TEST_MCP.SERVER);
  };
  async function callShelfTool(name: string, args: Record<string, unknown> = {}) {
    if (!shelfMcp) throw new Error('Missing Shelf MCP endpoint in ACP request');
    const mcp = new Client({ name: 'antigravity-fixture', version: '1' });
    try {
      await mcp.connect(new StreamableHTTPClientTransport(new URL(shelfMcp.url), {
        requestInit: { headers: Object.fromEntries(shelfMcp.headers.map(({ name, value }) => [name, value])) },
      }));
      return await mcp.callTool({ name, arguments: args });
    } finally { await mcp.close(); }
  }
  let model = 'fixture-default', effort = 'low', mode = 'ask';
  const options = (): SessionConfigOption[] => [
    { id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: model, options: [{ value: 'fixture-default', name: 'Fixture default' }, { value: 'fixture-chosen', name: 'Fixture chosen' }] },
    { id: 'effort', category: 'thought_level', type: 'select', name: 'Effort', currentValue: effort, options: model === 'fixture-chosen' ? [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] : [{ value: 'low', name: 'Low' }] },
  ];
  const currentState = () => ({
    configOptions: options(),
    modes: { currentModeId: mode, availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }, { id: 'execute', name: 'Execute' }, { id: 'auto', name: 'Auto' }] },
  });
  const restoreDefaults = () => {
    model = 'fixture-default'; effort = 'low'; mode = 'ask';
    return currentState();
  };
  const mock = agent({ name: 'shelf-antigravity-fixture' })
    .onRequest('initialize', ({ params }) => ({ protocolVersion: params.protocolVersion,
      authMethods: [{ id: ANTIGRAVITY.authMethod, name: 'Personal Google' }], agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } } }))
    .onRequest('authenticate', ({ params }) => {
      if (manual) throw new Error('Manual login must use cached credentials through session/new');
      if (params.methodId !== ANTIGRAVITY.authMethod) throw new Error('Unexpected auth method');
      return {};
    })
    .onRequest('session/new', async ({ client, params }) => {
      if (manual && !manualSignedIn) throw new Error('Fixture requires manual sign-in');
      sessionCwd = params.cwd;
      captureMcp(params.mcpServers);
      if (sessionCount && !fs.existsSync(path.join(params.cwd, GATE.RELEASE_PROMPT_BEFORE_CLEAR))) {
        throw new Error('Fixture expected the original conversation to be restored');
      }
      if (fs.existsSync(path.join(params.cwd, GATE.FAIL_REPLACEMENT))) throw new Error('Fixture refused session replacement');
      sessionId = `antigravity-renderer-session-${++sessionCount}`;
      await client.notify('session/update', { sessionId, update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: commands(params.cwd),
      } });
      return { sessionId, ...restoreDefaults() };
    })
    .onRequest('session/load', async ({ params, client }) => {
      // The worker fixture can be reopened in a fresh process after its first assignment.
      if (!sessionId && params.sessionId === 'antigravity-renderer-session-1'
        && fs.existsSync(path.join(params.cwd, 'worker-fixture.txt'))) {
        sessionId = params.sessionId;
        sessionCount = 1;
        sessionCwd = params.cwd;
      }
      if (params.sessionId !== sessionId) throw new Error('Fixture expected the original session ID');
      captureMcp(params.mcpServers);
      await client.notify('session/update', { sessionId: params.sessionId, update: {
        sessionUpdate: 'available_commands_update', availableCommands: commands(params.cwd),
      } });
      return restoreDefaults();
    })
    .onRequest('session/resume', async ({ params, client }) => {
      if (!sessionId) {
        // Stop recovery starts a fresh CLI with the original native session ID.
        sessionId = params.sessionId;
        sessionCwd = params.cwd;
        sessionCount = Number(sessionId.split('-').at(-1));
        restoreDefaults();
      }
      if (params.sessionId !== sessionId) throw new Error('Fixture expected the original session ID');
      captureMcp(params.mcpServers ?? []);
      await client.notify('session/update', { sessionId, update: {
        sessionUpdate: 'available_commands_update', availableCommands: commands(params.cwd),
      } });
      return currentState();
    })
    .onRequest('session/set_config_option', ({ params }) => {
      if (params.configId === 'model') model = String(params.value);
      else if (params.configId === 'effort') {
        if (params.value === 'high' && model !== 'fixture-chosen') throw new Error('High requires the chosen model');
        effort = String(params.value);
      }
      else throw new Error('Unknown fixture option');
      return { configOptions: options() };
    })
    .onRequest('session/set_mode', async ({ params, client }) => {
      if (params.sessionId !== sessionId) throw new Error('Fixture expected mode to be set on the original session');
      if (params.modeId === 'execute') {
        fs.writeFileSync(path.join(sessionCwd, GATE.EXECUTE_REQUESTED), '');
        await waitForFixtureFile(sessionCwd, GATE.CONFIRM_EXECUTE);
      }
      mode = params.modeId;
      await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: mode } });
      return {};
    })
    .onNotification('session/cancel', () => { cancel?.(); cancel = undefined; })
    .onRequest('session/prompt', async ({ params, client }) => {
      if (params.sessionId !== sessionId) throw new Error('Fixture expected the next prompt on the original session');
      promptCount++;
      const text = params.prompt.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
      if (text === ANTIGRAVITY_TEST_PLAN_PROMPT) {
        const toolCallId = 'fixture-update-steps';
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'tool_call', title: UPDATE_STEPS_TITLE, toolCallId, kind: 'other', status: 'pending',
        } });
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress',
          rawInput: { steps: [{ title: 'Inspect workspace', status: 'in_progress' }, { title: 'Verify result', status: 'pending' }] },
        } });
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
          rawInput: { steps: [{ title: 'Inspect workspace', status: 'done' }, { title: 'Verify result', status: 'in_progress' }] },
        } });
      }
      if (text === ANTIGRAVITY_TEST_QUOTA.PROMPT) {
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'usage_update', used: 42, size: 100,
        } });
      }
      if (text === 'wait before clear') await waitForFixtureFile(sessionCwd, GATE.RELEASE_PROMPT_BEFORE_CLEAR);
      if (text.includes('wait-for-stop')) {
        await new Promise<void>(resolve => { cancel = resolve; });
        if (text === 'wait-for-stop') {
          fs.writeFileSync(path.join(sessionCwd, GATE.CANCEL_REQUESTED), '');
          await waitForFixtureFile(sessionCwd, GATE.CONFIRM_CANCEL);
        }
        if (text === 'wait-for-stop-failure') return { stopReason: 'end_turn' as const };
        return { stopReason: 'cancelled' as const };
      }
      if (text === 'read uploaded fixture') {
        const link = params.prompt.find(block => block.type === 'resource_link');
        const content = link ? `${link.name}: ${fs.readFileSync(fileURLToPath(link.uri), 'utf8')}` : 'Missing attachment resource link';
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: content },
        } });
      } else if (text === `/${FIXTURE_SKILL}` && skillFile) {
        const content = fs.readFileSync(skillFile, 'utf8');
        const marker = content.match(/^Fixture body: (.+)$/m)?.[1];
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${marker} from ${fs.realpathSync(skillFile)}` },
        } });
      } else if (text === ANTIGRAVITY_TEST_MCP.PROMPT) {
        if (!customMcp) throw new Error('Missing custom MCP server in ACP request');
        const { command, args, env } = customMcp;
        const mcp = new Client({ name: 'antigravity-custom-fixture', version: '1' });
        try {
          await mcp.connect(new StdioClientTransport({ command, args, cwd: sessionCwd,
            env: Object.fromEntries(env.map(({ name, value }) => [name, value])) }));
          const result = await mcp.callTool({ name: ANTIGRAVITY_TEST_MCP.TOOL });
          if (result.isError) throw new Error('Custom MCP tool failed');
          await client.notify('session/update', { sessionId: params.sessionId, update: {
            sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(result.content) },
          } });
        } finally { await mcp.close(); }
      } else if (text === STREAM.SAME_ID || text === STREAM.BATCHED || text === STREAM.DISTINCT_IDS) {
        const sameId = text !== STREAM.DISTINCT_IDS;
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_thought_chunk', messageId: sameId ? STREAM.COLLISION_ID : STREAM.THINKING_ID,
          content: { type: 'text', text: STREAM.THINKING },
        } });
        if (text === STREAM.SAME_ID) await waitForFixtureFile(sessionCwd, STREAM.RELEASE);
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', messageId: sameId ? STREAM.COLLISION_ID : STREAM.TEXT_ID,
          content: { type: 'text', text: STREAM.TEXT },
        } });
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', messageId: sameId ? STREAM.COLLISION_ID : STREAM.TEXT_ID,
          content: { type: 'text', text: STREAM.TEXT_TAIL },
        } });
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'tool_call', toolCallId: STREAM.COLLISION_ID,
          title: STREAM.TOOL_TITLE, kind: 'read', status: 'in_progress',
        } });
        await client.notify('session/update', { sessionId: params.sessionId, update: {
          sessionUpdate: 'tool_call_update', toolCallId: STREAM.COLLISION_ID,
          status: 'completed', rawOutput: STREAM.TOOL_OUTPUT,
        } });
      } else if (text === 'permission') {
        const result = await client.request('session/request_permission', { sessionId: params.sessionId,
          toolCall: { toolCallId: 'read-fixture', title: 'Read fixture' }, options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' },
          ] });
        const outcome = result.outcome.outcome === 'selected' ? result.outcome.optionId : 'cancelled';
        let response = `Permission outcome: ${outcome}`;
        if (outcome === 'yes') {
          const result = await callShelfTool(BOARD_TOOL.LIST);
          if (result.isError) throw new Error('Shelf MCP read failed');
          response += ` ${JSON.stringify(result.content)}`;
        }
        await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: response } } });
      } else {
        const delegated = text.match(/^\[Shelf delegation ([^\]]+)\]\nWork ID: ([^.]+)\./);
        const tool = text.match(/^fixture-tool (\S+) (.+)$/);
        let response = `Antigravity protocol fixture reply ${promptCount} (${model}/${effort}/${mode})`;
        if (sessionCount > 1) response += ` [${sessionId}]`;
        if (delegated && text.endsWith('Report fixture work')) {
          if (mode !== 'auto') throw new Error('Fixture worker received work before ACP Auto mode confirmation');
          const permission = await client.request('session/request_permission', { sessionId: params.sessionId,
            toolCall: { toolCallId: 'worker-execute', title: 'Execute fixture', name: 'run_command', kind: 'execute',
              rawInput: { CommandLine: 'fixture execution', BypassSandbox: true } },
            options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }] });
          if (permission.outcome.outcome !== 'selected' || permission.outcome.optionId !== 'once') {
            throw new Error('Fixture worker did not receive a one-time ACP grant');
          }
          const artifact = path.join(sessionCwd, 'worker-fixture.txt');
          fs.writeFileSync(artifact, 'autopilot worker\n');
          execFileSync(process.execPath, ['-e', "if (require('node:fs').readFileSync(process.argv[1], 'utf8') !== 'autopilot worker\\n') process.exit(1)", artifact],
            { cwd: sessionCwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
          const [, delegationId, workId] = delegated;
          const result = await callShelfTool(DELEGATION.TOOL.RESULT, { delegationId, workId, content: response });
          if (result.isError) throw new Error(JSON.stringify(result.content));
        }
        if (tool) {
          const [, name, args] = tool;
          const result = await callShelfTool(name, JSON.parse(args));
          response += ` ${JSON.stringify(result.content)}`;
        }
        await client.notify('session/update', { sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: response } } });
      }
      return { stopReason: 'end_turn' as const };
    });
  const backend = createAntigravityBackend({
    root: () => root, openAgent: () => ({ target: mock }), getShelfMcp, projectEnv,
    openManualLogin: manual ? ({ onUrl, signal }) => {
      let submit!: (code: string) => void;
      const done = new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error('Fixture login cancelled'));
        signal.addEventListener('abort', abort, { once: true });
        submit = code => {
          signal.removeEventListener('abort', abort);
          if (code !== MANUAL.CODE) { reject(new Error('Fixture login rejected')); return; }
          manualSignedIn = true;
          resolve();
        };
      });
      queueMicrotask(() => onUrl(MANUAL.URL));
      return { done, submit };
    } : undefined,
    readUsage: async () => {
      const controlDir = projectEnv[ANTIGRAVITY_TEST_QUOTA.CONTROL_DIR_ENV];
      if (controlDir) {
        fs.appendFileSync(path.join(controlDir, ANTIGRAVITY_TEST_QUOTA.STARTED), 'usage\n');
        await waitForFixtureFile(controlDir, ANTIGRAVITY_TEST_QUOTA.RELEASE);
        if (fs.existsSync(path.join(controlDir, ANTIGRAVITY_TEST_QUOTA.FAIL))) throw new Error('Fixture usage failure');
      }
      return JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
        { buckets: [
          { id: 'gemini-5h', remaining_fraction: 0.73 },
          { id: 'gemini-weekly', remaining_fraction: 0.86 },
        ] },
      ] } } });
    },
  });
  return { ...backend, async dispose() { await backend.dispose(); fs.rmSync(root, { recursive: true, force: true }); } };
}
