import { describe, expect, it, vi } from 'vitest';
import { assertProviderInput } from './provider-input-policy';
import { createMessageSender } from './message-sender';
import { createAgentInputMessage } from '@shared/agent-input';

describe('trusted manual entry for interactive providers', () => {
  it('does not grant trust to internal dispatch labeled agent-view', async () => {
    const dispatch = vi.fn();
    const sender = createMessageSender({ target: () => ({ provider: 'antigravity' }), report: vi.fn(),
      execute: async (target, _message, _written, _selection, interactive) => {
        assertProviderInput(target.provider, interactive); dispatch();
      } });
    const input = createAgentInputMessage({ source: { kind: 'agent-view' }, content: 'internal autopilot input' });
    if (!input.ok) throw new Error(input.error);
    expect(await sender.submit('tab', input.message)).toMatchObject({ ok: false, error: { message: expect.stringContaining('typed in its Shelf tab') } });
    expect(dispatch).not.toHaveBeenCalled();
    await sender.submit('tab', input.message, { interactive: true });
    expect(dispatch).toHaveBeenCalledOnce();
  });
  it('preserves automated input for existing providers', () => {
    for (const provider of ['claude', 'copilot', 'codex', 'fake']) expect(() => assertProviderInput(provider, false)).not.toThrow();
  });
});
