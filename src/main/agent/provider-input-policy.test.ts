import { expect, it } from 'vitest';
import { assertProviderInput } from './provider-input-policy';
import { AGENT_INPUT_SOURCE as SOURCE } from '@shared/agent-input';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';

it('allows Shelf View and delegation prompts for Antigravity while excluding Telegram', () => {
  expect(() => assertProviderInput(ANTIGRAVITY_PROVIDER, { kind: SOURCE.AGENT_VIEW })).not.toThrow();
  expect(() => assertProviderInput(ANTIGRAVITY_PROVIDER,
    { kind: SOURCE.AGENT, agentViewId: 'view', displayName: 'Worker' })).not.toThrow();
  expect(() => assertProviderInput(ANTIGRAVITY_PROVIDER, { kind: SOURCE.TELEGRAM })).toThrow('Telegram');
  expect(() => assertProviderInput('claude', { kind: SOURCE.TELEGRAM })).not.toThrow();
});
