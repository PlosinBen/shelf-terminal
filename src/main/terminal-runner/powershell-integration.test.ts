import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import powerShellIntegration from './powershell-integration.ps1?raw';

const pwsh = process.env.SHELF_TEST_PWSH;

it.skipIf(!pwsh || process.platform === 'win32')('runs the prompt wrapper with a real pwsh engine and simulated Windows locations', () => {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version Latest',
    'function global:prompt { "original prompt ($?)> " }',
    'function Get-History { [pscustomobject]@{ Id = $global:fixtureHistory } }',
    "function Get-Location { [pscustomobject]@{ Provider = @{ Name = $global:fixtureProvider }; ProviderPath = 'C:\\日本 #100%' } }",
    "$global:fixtureProvider = 'FileSystem'",
    '$global:fixtureHistory = 1',
    "$env:SHELF_TERMINAL_HOST = 'fixture.test'",
    "$env:SHELF_TERMINAL_ID = 'fixture'",
    powerShellIntegration,
    'prompt',
    '$global:fixtureHistory = 2',
    "& /bin/sh -c 'exit 7'",
    'prompt',
    '"LAST_NATIVE=$LASTEXITCODE"',
    '$global:fixtureHistory = 3',
    "$global:fixtureProvider = 'Environment'",
    'prompt',
    '$global:fixtureHistory = 4',
    "Write-Error 'fixture PowerShell failure' -ErrorAction Continue 2>$null",
    'prompt',
  ].join('\n');
  const output = execFileSync(pwsh!, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  const cwd = '\x1b]7;file://fixture.test/C:/%E6%97%A5%E6%9C%AC%20%23100%25\x07';
  expect(output.split(cwd)).toHaveLength(3);
  expect(output).toContain('\x1b]133;A;aid=fixture\x07' + cwd + 'original prompt (True)> \x1b]133;B;aid=fixture\x07');
  expect(output).toContain('\x1b]133;A;aid=fixture\x07' + cwd + 'original prompt (False)> \x1b]133;B;aid=fixture\x07');
  expect(output).toContain('\x1b]133;D;7;aid=fixture\x07');
  expect(output).toContain('LAST_NATIVE=7');
  expect(output).toContain('\x1b]133;D;0;aid=fixture\x07\x1b]133;A;aid=fixture\x07');
  expect(output).toContain('\x1b]133;D;1;aid=fixture\x07\x1b]133;A;aid=fixture\x07');
  expect(output).not.toContain('\x1b]133;C');
});
