import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import type { AgentInputSource } from '@shared/agent-input';
import { ANTIGRAVITY, acceptsAntigravityPromptSource } from '@shared/antigravity';

export function assertProviderInput(provider: string, source: AgentInputSource): void {
  if (provider === ANTIGRAVITY_PROVIDER && !acceptsAntigravityPromptSource(source)) throw new Error(ANTIGRAVITY.inputError);
}
