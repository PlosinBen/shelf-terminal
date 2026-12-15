import { describe, expect, it } from 'vitest';
import pkg from '../package.json';

describe('test:e2e script environment isolation', () => {
  it('unsets ELECTRON_RUN_AS_NODE for both build and Playwright', () => {
    const script = pkg.scripts['test:e2e'];
    const unsetPrefix = 'env -u ELECTRON_RUN_AS_NODE NODE_ENV=test';

    expect(script).toBe(
      `${unsetPrefix} npm run build && ${unsetPrefix} npx playwright test --project=e2e`,
    );
  });
});

describe('test:agent-deploy script', () => {
  it('passes spec args through to Playwright and preserves its exit code after cleanup', () => {
    const script = pkg.scripts['test:agent-deploy'];
    expect(script).toContain('npx playwright test --project=agent-deploy "$@"');
    expect(script).toContain('status=$?; docker rm -f shelf-agent-test shelf-agent-test-musl shelf-agent-test-copilot; exit $status');
  });
});

describe('macOS packaging', () => {
  it('pins both release targets to Apple Silicon (arm64)', () => {
    expect(pkg.build.mac.target).toEqual([
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['arm64'] },
    ]);
  });
});

describe('packaged provider runtimes', () => {
  const build = pkg.build;

  it('includes Claude companions and unpacks both executable names', () => {
    expect(build.files).toContain('node_modules/@anthropic-ai/claude-agent-sdk-*/**/*');
    expect(build.asarUnpack).toEqual([
      'node_modules/@anthropic-ai/claude-agent-sdk-*/claude',
      'node_modules/@anthropic-ai/claude-agent-sdk-*/claude.exe',
    ]);
  });

  it('includes the Copilot JS SDK and ships the standalone CLI separately', () => {
    expect(build.files).toEqual(expect.arrayContaining([
      'node_modules/@microsoft/copilot-sdk/**/*',
      '!node_modules/@microsoft/copilot-sdk-*/**/*',
      '!node_modules/koffi/**/*',
      '!node_modules/@koromix/koffi-*/**/*',
      '!node_modules/@github/copilot/**/*',
      '!node_modules/@github/copilot-darwin-*/**/*',
      '!node_modules/@github/copilot-linux-*/**/*',
      '!node_modules/@github/copilot-win32-*/**/*',
    ]));
    expect(build.extraResources.filter(({ to }) => to.startsWith('copilot-cli'))).toEqual([
      { from: 'node_modules/@github', to: 'copilot-cli/@github', filter: ['copilot-*-*/**/*'] },
    ]);
  });

  it('ships the Codex CLI and native tree without voice assets', () => {
    expect(build.files).toContain('!node_modules/@openai/codex/**/*');
    expect(build.files).toContain('!node_modules/@openai/codex-*/**/*');
    expect(build.extraResources.filter(({ to }) => to.startsWith('codex-cli'))).toEqual([
      {
        from: 'node_modules/@openai',
        to: 'codex-cli/node_modules/@openai',
        filter: [
          'codex/bin/**/*',
          'codex/package.json',
          'codex/LICENSE',
          'codex-*-*/vendor/**/*',
          '!codex-*-*/vendor/*/codex-resources/voice{,/**/*}',
          'codex-*-*/package.json',
        ],
      },
    ]);
  });
});
