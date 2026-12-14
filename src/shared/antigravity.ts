import { antigravityArtifact, type AntigravityArtifact } from './antigravity-runtime';
import { AGENT_INPUT_SOURCE, type AgentInputSource } from './agent-input';

/** Official CLI contract pinned by Shelf; no system PATH or API-key fallback. */
export const ANTIGRAVITY = {
  authMethod: 'oauth-personal',
  projectEnvKey: 'SHELF_ANTIGRAVITY_PROJECT_ENV',
  manualLoginEnvKey: 'SHELF_ANTIGRAVITY_MANUAL_LOGIN',
  submitLoginCode: 'antigravity_submit_login_code',
  platformError: 'Antigravity currently requires local macOS on Apple Silicon or Intel.',
  inputError: 'Antigravity requires a Shelf input source.',
} as const;

export function assertAntigravityPlatformSupport(connector: string, platform: string, arch: string): AntigravityArtifact {
  const artifact = antigravityArtifact(platform, arch);
  if (connector !== 'local' || !artifact) throw new Error(ANTIGRAVITY.platformError);
  return artifact;
}

export function acceptsAntigravityPromptSource(source: AgentInputSource | undefined): boolean {
  return source?.kind === AGENT_INPUT_SOURCE.AGENT_VIEW
    || source?.kind === AGENT_INPUT_SOURCE.AGENT;
}
