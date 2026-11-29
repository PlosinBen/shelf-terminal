// SHELF_TEST_MODE only: real adapter and ACP SDK, no CLI or account access.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent, type SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { createAntigravityBackend } from './index';
import { ANTIGRAVITY } from '@shared/antigravity';

export function createAntigravityTestBackend() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-renderer-'));
  let cancel: (() => void) | undefined;
  let promptCount = 0;
  let model = 'fixture-default', effort = 'low', mode = 'ask';
  const options = (): SessionConfigOption[] => [
    { id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: model, options: [{ value: 'fixture-default', name: 'Fixture default' }, { value: 'fixture-chosen', name: 'Fixture chosen' }] },
    { id: 'effort', category: 'thought_level', type: 'select', name: 'Effort', currentValue: effort, options: model === 'fixture-chosen' ? [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] : [{ value: 'low', name: 'Low' }] },
  ];
  const restoreDefaults = () => {
    model = 'fixture-default'; effort = 'low'; mode = 'ask';
    return { configOptions: options(), modes: { currentModeId: mode, availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] } };
  };
  const mock = agent({ name: 'shelf-antigravity-fixture' })
    .onRequest('initialize', ({ params }) => ({ protocolVersion: params.protocolVersion,
      authMethods: [{ id: ANTIGRAVITY.authMethod, name: 'Personal Google' }], agentCapabilities: { loadSession: true } }))
    .onRequest('authenticate', ({ params }) => {
      if (params.methodId !== ANTIGRAVITY.authMethod) throw new Error('Unexpected auth method');
      return {};
    })
    .onRequest('session/new', async ({ client }) => {
      const sessionId = 'antigravity-renderer-session';
      await client.notify('session/update', { sessionId, update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'fixture-help', description: 'Show fixture help' }],
      } });
      return { sessionId, ...restoreDefaults() };
    })
    .onRequest('session/load', () => restoreDefaults())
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
      mode = params.modeId;
      await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: mode } });
      return {};
    })
    .onNotification('session/cancel', () => { cancel?.(); cancel = undefined; })
    .onRequest('session/prompt', async ({ params, client }) => {
      promptCount++;
      const text = params.prompt.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
      if (text.includes('wait-for-stop')) {
        await new Promise<void>(resolve => { cancel = resolve; });
        return { stopReason: 'cancelled' as const };
      }
      if (text.includes('permission')) {
        const result = await client.request('session/request_permission', { sessionId: params.sessionId,
          toolCall: { toolCallId: 'read-fixture', title: 'Read fixture' }, options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' },
          ] });
        await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `Permission outcome: ${result.outcome.outcome === 'selected' ? result.outcome.optionId : 'cancelled'}` } } });
      } else await client.notify('session/update', { sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Antigravity protocol fixture reply ${promptCount} (${model}/${effort}/${mode})` } } });
      return { stopReason: 'end_turn' as const };
    });
  const backend = createAntigravityBackend({ root: () => root, openAgent: () => ({ target: mock }) });
  return { ...backend, dispose() { backend.dispose(); fs.rmSync(root, { recursive: true, force: true }); } };
}
