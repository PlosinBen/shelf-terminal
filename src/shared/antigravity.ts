import { AGENT_INPUT_SOURCE, type AgentInputSource } from './agent-input';

/** Official CLI contract pinned by Shelf; no system PATH or API-key fallback. */
export const ANTIGRAVITY = {
  version: '1.5.20',
  authMethod: 'oauth-personal',
  projectEnvKey: 'SHELF_ANTIGRAVITY_PROJECT_ENV',
  archiveUrl: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.20-6722198040346624/darwin-arm/cli_mac_arm64.tar.gz',
  archiveSha512: '06e86a6cf6d7a23b81228675603bd7550bdb5d491d78fb01100dad8880b07e87435c40f636399bf3437ab377712d5d35f180041c7324b8a1c4860428e60779c0',
  binarySha256: '5928eb6cde4b8d0bdf40808e5b9ced4769ed1ca3ca9d95e2344678ef0bebbf14',
  platformError: 'Antigravity currently supports local macOS Apple Silicon only.',
  inputError: 'Antigravity accepts Shelf Agent View and delegation prompts. Telegram and source-bound app skill invocations are unavailable.',
} as const;

export function antigravitySupported(platform: string, arch: string): boolean {
  return platform === 'darwin' && arch === 'arm64';
}

export function acceptsAntigravityPromptSource(source: AgentInputSource | undefined): boolean {
  return source?.kind === AGENT_INPUT_SOURCE.AGENT_VIEW || source?.kind === AGENT_INPUT_SOURCE.AGENT;
}
