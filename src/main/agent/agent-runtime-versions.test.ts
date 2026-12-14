import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import {
  ANTIGRAVITY_PROVIDER,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  COPILOT_PROVIDER,
  visibleAgentProviderEntries,
} from '@shared/agent-providers';
import { antigravityArtifact } from '@shared/antigravity-runtime';
import rootPackage from '../../../package.json';
import {
  NODE_VERSION,
  CLAUDE_SDK_VERSION,
  COPILOT_CLI_VERSION,
  CODEX_CLI_VERSION,
  PROVIDER_RUNTIME_VERSIONS,
  SHARED_RUNTIME_VERSIONS,
  codexNativePackageName,
  nodeArchiveName,
  nodeDownloadUrl,
  claudePackageName,
  claudeTarballUrl,
  copilotPackageName,
  copilotTarballUrl,
  codexNativeTarballUrl,
} from './agent-runtime-versions';
import { REMOTE_NODE_RANGE, isRemoteNodeSupported, UnsupportedTargetError, type RuntimeTarget } from './runtime-target';

const X64_GLIBC: RuntimeTarget = { arch: 'x64', libc: 'glibc' };
const ARM64_GLIBC: RuntimeTarget = { arch: 'arm64', libc: 'glibc' };
const X64_MUSL: RuntimeTarget = { arch: 'x64', libc: 'musl' };

describe('NODE_VERSION', () => {
  it('pins the validated Node 24 runtime within the SDK-supported range', () => {
    expect(NODE_VERSION).toBe('v24.22.3');
    expect(isRemoteNodeSupported(NODE_VERSION)).toBe(true);
  });
});

describe('nodeArchiveName (glibc only)', () => {
  it('builds the linux glibc archive name', () => {
    expect(nodeArchiveName(X64_GLIBC)).toBe(`node-${NODE_VERSION}-linux-x64`);
    expect(nodeArchiveName(ARM64_GLIBC)).toBe(`node-${NODE_VERSION}-linux-arm64`);
  });
  it('throws on a musl target (defensive — rejected upstream)', () => {
    expect(() => nodeArchiveName(X64_MUSL)).toThrow(UnsupportedTargetError);
  });
});

describe('nodeDownloadUrl', () => {
  it('glibc → nodejs.org official dist (.tar.gz, no extra decoder needed)', () => {
    expect(nodeDownloadUrl(X64_GLIBC)).toBe(
      `https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-x64.tar.gz`,
    );
    expect(nodeDownloadUrl(ARM64_GLIBC)).toContain('https://nodejs.org/dist/');
  });
  it('throws on musl (no official musl Node)', () => {
    expect(() => nodeDownloadUrl(X64_MUSL)).toThrow(UnsupportedTargetError);
  });
});

describe('claudePackageName', () => {
  it('glibc package per arch', () => {
    expect(claudePackageName(ARM64_GLIBC)).toBe('@anthropic-ai/claude-agent-sdk-linux-arm64');
    expect(claudePackageName(X64_GLIBC)).toBe('@anthropic-ai/claude-agent-sdk-linux-x64');
  });
  it('musl package per arch (official -musl companion exists for both)', () => {
    expect(claudePackageName(X64_MUSL)).toBe('@anthropic-ai/claude-agent-sdk-linux-x64-musl');
    expect(claudePackageName({ arch: 'arm64', libc: 'musl' })).toBe(
      '@anthropic-ai/claude-agent-sdk-linux-arm64-musl',
    );
  });
});

describe('claudeTarballUrl', () => {
  it('builds scoped registry tarball URL (path keeps scope, filename unscoped)', () => {
    expect(claudeTarballUrl(ARM64_GLIBC, '0.3.159')).toBe(
      'https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.159.tgz',
    );
    expect(claudeTarballUrl(X64_MUSL, '0.3.159')).toBe(
      'https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64-musl/-/claude-agent-sdk-linux-x64-musl-0.3.159.tgz',
    );
  });
});

const {
  [CLAUDE_PROVIDER]: claude,
  [COPILOT_PROVIDER]: copilot,
  [CODEX_PROVIDER]: codex,
  [ANTIGRAVITY_PROVIDER]: antigravity,
} = PROVIDER_RUNTIME_VERSIONS;
const directPackages = {
  ...claude,
  ...copilot,
  ...codex,
  ...SHARED_RUNTIME_VERSIONS.npm,
};

interface InstalledManifest {
  version: string;
  optionalDependencies?: Record<string, string>;
  copilotCliVersion?: string;
  engines?: { node?: string };
}

function installedManifest(name: string): InstalledManifest {
  return JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8'));
}

describe('provider runtime version manifest', () => {
  it('covers exactly the product-visible providers', () => {
    expect(Object.keys(PROVIDER_RUNTIME_VERSIONS).sort()).toEqual(
      visibleAgentProviderEntries(false).map(([id]) => id).sort(),
    );
  });

  it.each(Object.entries(directPackages))('%s has an exact root pin and matching installation', (name, version) => {
    expect(rootPackage.dependencies[name as keyof typeof directPackages]).toBe(version);
    expect(installedManifest(name).version).toBe(version);
  });

  it('aligns the Copilot SDK with the CLI pin and remote Node gate', () => {
    const sdk = installedManifest('@microsoft/copilot-sdk');
    expect(sdk.copilotCliVersion).toBe(COPILOT_CLI_VERSION);
    expect(sdk.engines?.node).toBe(REMOTE_NODE_RANGE);
  });

  const nonLinuxPlatforms = ['darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64'];
  const linuxTargets = [X64_GLIBC, ARM64_GLIBC, X64_MUSL, { arch: 'arm64', libc: 'musl' }] satisfies RuntimeTarget[];

  it('aligns Claude and Copilot companion versions across platforms', () => {
    const claudeSdk = installedManifest('@anthropic-ai/claude-agent-sdk');
    const copilotCli = installedManifest('@github/copilot');
    const copilotSdk = installedManifest('@microsoft/copilot-sdk');
    for (const name of [
      ...linuxTargets.map(claudePackageName),
      ...nonLinuxPlatforms.map((platform) => `@anthropic-ai/claude-agent-sdk-${platform}`),
    ]) {
      expect(claudeSdk.optionalDependencies?.[name], name).toBe(CLAUDE_SDK_VERSION);
    }
    for (const name of [
      ...linuxTargets.map(copilotPackageName),
      ...nonLinuxPlatforms.map((platform) => `@github/copilot-${platform}`),
    ]) {
      expect(copilotCli.optionalDependencies?.[name], name).toBe(COPILOT_CLI_VERSION);
      const nativeSdk = name.replace('@github/copilot-', '@microsoft/copilot-sdk-');
      expect(copilotSdk.optionalDependencies?.[nativeSdk], nativeSdk).toBe(copilotSdk.version);
    }
  });

  it('aligns the Codex platform aliases with the canonical package version', () => {
    const cli = installedManifest('@openai/codex');
    for (const arch of ['arm64', 'x64'] as const) {
      expect(cli.optionalDependencies?.[codexNativePackageName(arch)]).toBe(`npm:@openai/codex@${CODEX_CLI_VERSION}-linux-${arch}`);
    }
    for (const platform of nonLinuxPlatforms) {
      expect(cli.optionalDependencies?.[`@openai/codex-${platform}`]).toBe(`npm:@openai/codex@${CODEX_CLI_VERSION}-${platform}`);
    }
  });

  it.each([
    ['arm64', 'darwin-arm/cli_mac_arm64.tar.gz'],
    ['x64', 'darwin-x64/cli_mac_x64.tar.gz'],
  ])('pins the official Antigravity macOS %s artifact and both hashes', (arch, path) => {
    const artifact = antigravityArtifact('darwin', arch);
    if (!artifact) throw new Error(`Missing Antigravity artifact for ${arch}`);
    expect(artifact.version).toBe(antigravity.version);
    expect(artifact.target).toBe(`darwin-${arch}`);
    const url = new URL(artifact.archiveUrl);
    expect(url.origin).toBe('https://storage.googleapis.com');
    const releasePrefix = `/antigravity-public/antigravity-cli/${antigravity.version}-`;
    expect(url.pathname.startsWith(releasePrefix)).toBe(true);
    const [build, ...artifactPath] = url.pathname.slice(releasePrefix.length).split('/');
    expect(build).toMatch(/^\d+$/);
    expect(artifactPath.join('/')).toBe(path);
    expect(artifact.archiveSha512).toMatch(/^[a-f0-9]{128}$/);
    expect(artifact.binarySha256).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('copilotPackageName / copilotTarballUrl', () => {
  it('uses linux / linuxmusl variant prefix per (arch × libc)', () => {
    expect(copilotPackageName(X64_GLIBC)).toBe('@github/copilot-linux-x64');
    expect(copilotPackageName(ARM64_GLIBC)).toBe('@github/copilot-linux-arm64');
    expect(copilotPackageName(X64_MUSL)).toBe('@github/copilot-linuxmusl-x64');
    expect(copilotPackageName({ arch: 'arm64', libc: 'musl' })).toBe('@github/copilot-linuxmusl-arm64');
  });
  it('builds the scoped registry tarball URL', () => {
    expect(copilotTarballUrl(X64_GLIBC, '1.0.56')).toBe(
      'https://registry.npmjs.org/@github/copilot-linux-x64/-/copilot-linux-x64-1.0.56.tgz',
    );
  });
});

describe('codexNativeTarballUrl', () => {
  it('uses the Codex alias package tarball name, not the target package name', () => {
    expect(codexNativeTarballUrl('arm64', CODEX_CLI_VERSION)).toBe(
      `https://registry.npmjs.org/@openai/codex/-/codex-${CODEX_CLI_VERSION}-linux-arm64.tgz`,
    );
  });
});
