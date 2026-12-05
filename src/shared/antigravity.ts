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

export function validAntigravityLoginCode(code: unknown): code is string {
  return typeof code === 'string' && code.length > 0 && code.length <= 2048 && /^[\x21-\x7e]+$/.test(code);
}

export interface AntigravityArtifact {
  readonly target: string;
  readonly version: string;
  readonly archiveUrl: string;
  readonly archiveSha512: string;
  readonly binarySha256: string;
}

const release = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-6662629461196800';
const macArtifacts = {
  arm64: {
    target: 'darwin-arm64',
    version: '1.5.21',
    archiveUrl: `${release}/darwin-arm/cli_mac_arm64.tar.gz`,
    archiveSha512: '57774b4dfe6450f0be611f108fb5321d821291631fcee9372f4630d373426a41085b22883c4b33540f28e9b666b64a4dc21b45f42059223ec373e5ed1ef288fe',
    binarySha256: 'fcfb9a1f8858539d5614be91dd7466becaeeb7df48ef046c6bfa13594478c905',
  },
  x64: {
    target: 'darwin-x64',
    version: '1.5.21',
    archiveUrl: `${release}/darwin-x64/cli_mac_x64.tar.gz`,
    archiveSha512: '1127942c313690d61522fcb7f23d33b4763e04a6ec0bfae3a79a1fb00bdc529f11b82223f74b4edc57a870381ccc295258a0f352a0b3d1adb6685644b43f9e8e',
    binarySha256: '8b84a200fdf31bdd7be3b3e40d64c969b7adde3ca7cf9611aa8f4e74e55af9e6',
  },
} satisfies Record<'arm64' | 'x64', AntigravityArtifact>;

export function antigravityArtifact(platform: string, arch: string): AntigravityArtifact | undefined {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return macArtifacts[arch];
}

export function assertAntigravityPlatformSupport(connector: string, platform: string, arch: string): AntigravityArtifact {
  const artifact = antigravityArtifact(platform, arch);
  if (connector !== 'local' || !artifact) throw new Error(ANTIGRAVITY.platformError);
  return artifact;
}

export function acceptsAntigravityPromptSource(source: AgentInputSource | undefined): boolean {
  return source?.kind === AGENT_INPUT_SOURCE.AGENT_VIEW
    || source?.kind === AGENT_INPUT_SOURCE.AGENT
    || source?.kind === AGENT_INPUT_SOURCE.TELEGRAM;
}
