import { expect, it } from 'vitest';
import { assertProviderInput } from './provider-input-policy';
import { AGENT_INPUT_SOURCE as SOURCE } from '@shared/agent-input';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';

it('allows Shelf View, delegation and Telegram prompts for Antigravity', () => {
  expect(() => assertProviderInput(ANTIGRAVITY_PROVIDER, { kind: SOURCE.AGENT_VIEW })).not.toThrow();
  expect(() => assertProviderInput(ANTIGRAVITY_PROVIDER,
    { kind: SOURCE.AGENT, agentViewId: 'view', displayName: 'Worker' })).not.toThrow();
  expect(() => assertProviderInput(ANTIGRAVITY_PROVIDER, { kind: SOURCE.TELEGRAM })).not.toThrow();
  expect(() => assertProviderInput('claude', { kind: SOURCE.TELEGRAM })).not.toThrow();
});
