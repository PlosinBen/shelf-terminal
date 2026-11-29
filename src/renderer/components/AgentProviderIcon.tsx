import React from 'react';
import { ANTIGRAVITY_PROVIDER, CLAUDE_PROVIDER, CODEX_PROVIDER, COPILOT_PROVIDER, type AgentProvider } from '@shared/agent-providers';
import { AgentIcon } from './icons';

// Local, licensed assets; provenance and notices live beside the SVGs.
// Keep the presentation mapping here rather than coupling the shared registry
// (also consumed by main/agent-server) to renderer asset URLs.
const providerIcons: Partial<Record<AgentProvider, string>> = {
  [COPILOT_PROVIDER]: new URL('../assets/agent-providers/copilot.svg', import.meta.url).href,
  [CODEX_PROVIDER]: new URL('../assets/agent-providers/codex.svg', import.meta.url).href,
  [ANTIGRAVITY_PROVIDER]: new URL('../assets/agent-providers/antigravity.svg', import.meta.url).href,
};

export function AgentProviderIcon({ provider }: { provider?: string }) {
  // Shelf's plain-text identifier, not an imitation of Claude's brand mark.
  if (provider === CLAUDE_PROVIDER) return <span className="agent-provider-letter" aria-hidden="true">C</span>;
  const asset = provider && Object.hasOwn(providerIcons, provider)
    ? providerIcons[provider as AgentProvider] : undefined;
  return asset
    ? <span className="agent-provider-mark" aria-hidden="true" style={{ maskImage: `url("${asset}")` }} />
    : <AgentIcon />;
}
