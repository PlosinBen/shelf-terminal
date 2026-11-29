// SHELF_TEST_MODE only: real adapter and ACP SDK, no CLI or account access.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agent } from '@agentclientprotocol/sdk/unstable';
import { createAntigravityBackend } from './index';
import { ANTIGRAVITY } from '@shared/antigravity';

export function createAntigravityTestBackend() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-renderer-'));
  let cancel: (() => void) | undefined;
  const mock = agent({ name: 'shelf-antigravity-fixture' })
    .onRequest('initialize', ({ params }) => ({ protocolVersion: params.protocolVersion,
      authMethods: [{ id: ANTIGRAVITY.authMethod, name: 'Personal Google' }], agentCapabilities: { loadSession: true } }))
    .onRequest('authenticate', ({ params }) => {
      if (params.methodId !== ANTIGRAVITY.authMethod) throw new Error('Unexpected auth method');
      return {};
    })
    .onRequest('session/new', () => ({ sessionId: 'antigravity-renderer-session' }))
    .onRequest('session/load', () => ({}))
    .onNotification('session/cancel', () => { cancel?.(); cancel = undefined; })
    .onRequest('session/prompt', async ({ params, client }) => {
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
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Antigravity protocol fixture reply' } } });
      return { stopReason: 'end_turn' as const };
    });
  const backend = createAntigravityBackend({ root: () => root, openAgent: () => ({ target: mock }) });
  return { ...backend, dispose() { backend.dispose(); fs.rmSync(root, { recursive: true, force: true }); } };
}
