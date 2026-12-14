export interface AntigravityArtifact {
  readonly target: string;
  readonly version: string;
  readonly archiveUrl: string;
  readonly archiveSha512: string;
  readonly binarySha256: string;
}

export const ANTIGRAVITY_VERSION = '1.5.30';
const buildId = '6546581994995712';
const release = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${ANTIGRAVITY_VERSION}-${buildId}`;
const macArtifacts = {
  arm64: {
    target: 'darwin-arm64',
    version: ANTIGRAVITY_VERSION,
    archiveUrl: `${release}/darwin-arm/cli_mac_arm64.tar.gz`,
    archiveSha512: 'e6fcb2c45c73fb3865dd7e15c41a42d93c2d20133dd99899f74e369f9e2580a40cd42b231c047948e2d41aef7400808a6a64b65002a321a5ae330f6c64c039c6',
    binarySha256: '7cd27f5a70f4ac8987f71f63bd46cea9be4eb02eb7782495dce665c7b37adc11',
  },
  x64: {
    target: 'darwin-x64',
    version: ANTIGRAVITY_VERSION,
    archiveUrl: `${release}/darwin-x64/cli_mac_x64.tar.gz`,
    archiveSha512: '8ac994f0f24e0817e5641ebfd51517d392f629570f8462cbdbc08a26df79609bdc939806670ce1e10fa0dd44d1e26f528b85f4fffd3b5812088cca99cbfadfec',
    binarySha256: '2dcd2bae87fdf081ae931fcce9069fce545aad230b2be0ba1cc8cd62ba5bfdea',
  },
} satisfies Record<'arm64' | 'x64', AntigravityArtifact>;

export function antigravityArtifact(platform: string, arch: string): AntigravityArtifact | undefined {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return macArtifacts[arch];
}
