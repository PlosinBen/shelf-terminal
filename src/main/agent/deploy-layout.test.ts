import { AGENT_PROVIDERS, FAKE_PROVIDER } from '@shared/agent-providers';
import { describe, it, expect } from 'vitest';
import {
  deployRoot,
  agentServerDir,
  remoteFilePath,
  deployFilesFor,
  deployFilesForTarget,
  executableDeployFiles,
  needsDeploy,
  missingFiles,
  cacheDir,
  cachedNodeBin,
  cachedClaudeBin,
  codexDeployFiles,
  type RemoteInventory,
} from './deploy-layout';
import { codexNativePackageName } from './agent-runtime-versions';

const GLIBC_FILES = deployFilesFor('glibc', 'claude');
const MUSL_FILES = deployFilesFor('musl', 'claude');

describe('deployRoot / remoteFilePath (POSIX, version-scoped)', () => {
  it('builds versioned root under <base>/.shelf/agent-server', () => {
    expect(deployRoot('~', '2.4.3')).toBe('~/.shelf/agent-server/2.4.3');
    expect(deployRoot('/root', '2.4.3')).toBe('/root/.shelf/agent-server/2.4.3');
  });
  it('agentServerDir is the version parent', () => {
    expect(agentServerDir('~')).toBe('~/.shelf/agent-server');
    expect(agentServerDir('/root/')).toBe('/root/.shelf/agent-server');
    expect(deployRoot('~', '2.4.3')).toBe(`${agentServerDir('~')}/2.4.3`);
  });
  it('trims trailing slashes on base', () => {
    expect(deployRoot('/root/', '1.0.0')).toBe('/root/.shelf/agent-server/1.0.0');
  });
  it('never emits backslashes (remote is always POSIX even from a Windows host)', () => {
    expect(remoteFilePath('~', '2.4.3', 'node')).toBe('~/.shelf/agent-server/2.4.3/node');
    expect(remoteFilePath('~', '2.4.3', 'index.mjs')).not.toContain('\\');
  });
});

describe('deployFilesFor', () => {
  it('glibc ships node; musl does not (uses remote node)', () => {
    expect(deployFilesFor('glibc', 'claude')).toEqual(['node', 'index.mjs', 'claude']);
    expect(deployFilesFor('musl', 'claude')).toEqual(['index.mjs', 'claude']);
  });
  it('ships the provider-specific binary (claude vs copilot)', () => {
    expect(deployFilesFor('glibc', 'copilot')).toEqual(['node', 'index.mjs', 'copilot']);
    expect(deployFilesFor('musl', 'copilot')).toEqual(['index.mjs', 'copilot']);
  });
  it('ships Codex as an adjacent node_modules tree on glibc only', () => {
    const files = codexDeployFiles('glibc', 'x64');
    expect(files).toEqual(expect.arrayContaining([
      'node',
      'index.mjs',
      'codex-cli/node_modules/@openai/codex/bin/codex.js',
      'codex-cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
      'codex-cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/codex-resources/bwrap',
      'codex-cli/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/codex-path/rg',
    ]));
    expect(files.some((file) => file.includes('/codex-resources/zsh/'))).toBe(false);
    expect(codexDeployFiles('glibc', 'arm64').some((file) => file.includes('/codex-resources/zsh/'))).toBe(false);
    expect(files.some((file) => file.includes('@openai/codex-sdk'))).toBe(false);
    expect(codexNativePackageName('arm64')).toBe('@openai/codex-linux-arm64');
  });
  it('rejects Codex on musl before any deploy work begins', () => {
    expect(() => deployFilesFor('musl', 'codex')).toThrow('Codex requires a glibc host');
    expect(() => deployFilesForTarget('musl', 'x64', 'codex')).toThrow('Codex requires a glibc host');
  });
  it('selects the Codex manifest from the complete target-aware helper', () => {
    expect(deployFilesForTarget('glibc', 'x64', 'codex')).toEqual(codexDeployFiles('glibc', 'x64'));
    expect(deployFilesForTarget('glibc', 'x64', 'claude')).toEqual(['node', 'index.mjs', 'claude']);
  });
  it('ships only the base runtime for the fake provider', () => {
    const { bin } = AGENT_PROVIDERS[FAKE_PROVIDER];
    expect(bin).toBeNull();
    expect(deployFilesForTarget('glibc', 'x64', bin)).toEqual(['node', 'index.mjs']);
    expect(deployFilesForTarget('musl', 'arm64', bin)).toEqual(['index.mjs']);
    expect(deployFilesForTarget('musl', 'x64', null)).toEqual(['index.mjs']);
  });
  it('does not invent a provider executable or chmod target for a null binding', () => {
    const glibc = deployFilesForTarget('glibc', 'x64', null);
    const musl = deployFilesForTarget('musl', 'x64', null);
    expect(executableDeployFiles('glibc', glibc, null)).toEqual(['node']);
    expect(executableDeployFiles('musl', musl, null)).toEqual([]);
  });
});

describe('needsDeploy / missingFiles (sentinel + expected files)', () => {
  const allPresent = (sentinel: boolean): RemoteInventory => ({
    sentinel,
    files: { node: true, 'index.mjs': true, claude: true },
  });

  it('needs deploy when sentinel missing even if files exist', () => {
    expect(needsDeploy(allPresent(false), GLIBC_FILES)).toBe(true);
  });
  it('needs deploy when an expected file is missing even with sentinel', () => {
    const inv: RemoteInventory = { sentinel: true, files: { node: true, claude: true } };
    expect(needsDeploy(inv, GLIBC_FILES)).toBe(true);
    expect(missingFiles(inv, GLIBC_FILES)).toEqual(['index.mjs']);
  });
  it('skips deploy when sentinel present AND all expected files exist', () => {
    expect(needsDeploy(allPresent(true), GLIBC_FILES)).toBe(false);
    expect(missingFiles(allPresent(true), GLIBC_FILES)).toEqual([]);
  });
  it('musl does not require node: a node-less inventory is complete for musl', () => {
    const inv: RemoteInventory = { sentinel: true, files: { 'index.mjs': true, claude: true } };
    expect(needsDeploy(inv, MUSL_FILES)).toBe(false);
    expect(missingFiles(inv, MUSL_FILES)).toEqual([]);
    // ...but the same inventory WOULD need node under glibc.
    expect(needsDeploy(inv, GLIBC_FILES)).toBe(true);
  });
  it('all expected missing when inventory empty', () => {
    expect(missingFiles({ sentinel: false, files: {} }, GLIBC_FILES)).toEqual(GLIBC_FILES);
  });
});

describe('host cache paths (host separators via path.join)', () => {
  it('cacheDir is per-target under runtime-cache', () => {
    expect(cacheDir('/u/data', 'x64-glibc')).toBe('/u/data/runtime-cache/x64-glibc');
  });
  it('cachedNodeBin points at <archive>/bin/node', () => {
    expect(cachedNodeBin('/u/data', 'arm64-glibc', 'node-v20.18.1-linux-arm64')).toBe(
      '/u/data/runtime-cache/arm64-glibc/node-v20.18.1-linux-arm64/bin/node',
    );
  });
  it('cachedClaudeBin is versioned by sdk version', () => {
    expect(cachedClaudeBin('/u/data', 'x64-musl', '0.3.159')).toBe(
      '/u/data/runtime-cache/x64-musl/claude-0.3.159/claude',
    );
  });
});
