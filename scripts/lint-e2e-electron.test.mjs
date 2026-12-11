import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const config = fileURLToPath(new URL('../.oxlintrc.json', import.meta.url));
const oxlint = fileURLToPath(new URL('../node_modules/oxlint/bin/oxlint', import.meta.url));
const launcherDiagnostic = 'Import launchElectron from e2e/launch-electron.ts or use the shared Electron fixture.';

function lintFixture(path, source) {
  const cwd = mkdtempSync(join(tmpdir(), 'shelf-e2e-lint-'));
  try {
    copyFileSync(config, join(cwd, '.oxlintrc.json'));
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);

    // GitHub Actions annotations omit the custom help text asserted by these tests.
    const result = spawnSync(process.execPath, [oxlint, '--format', 'default', path], { cwd, encoding: 'utf8' });
    if (result.error) throw result.error;
    return result;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test.each([
  ['e2e/example.spec.ts', "import { test, expect } from '@playwright/test';"],
  ['e2e/launch-electron.ts', "import { _electron as electron } from '@playwright/test';"],
  ['src/example.ts', "import { _electron } from '@playwright/test';"],
])('allows the import in %s', (path, source) => {
  const { status, stdout, stderr } = lintFixture(path, source);
  expect(status, stdout + stderr).toBe(0);
});

test.each([
  ['e2e/example.spec.ts', "import { _electron } from '@playwright/test';", launcherDiagnostic],
  ['e2e/nested/example.spec.ts', "import { test, _electron as electron } from '@playwright/test';", launcherDiagnostic],
  ['e2e/nested/launch-electron.ts', "import { _electron } from 'playwright';", launcherDiagnostic],
  ['e2e/example.spec.ts', "import { _electron } from 'playwright-core';", launcherDiagnostic],
  ['e2e/example.spec.ts', "import { test } from '@playwright/test'; test.only('focused', () => {});", 'Remove focused Playwright tests before committing.'],
])('rejects the import or focused test in %s (%s)', (path, source, diagnostic) => {
  const { status, stdout, stderr } = lintFixture(path, source);
  expect(status, stdout + stderr).toBe(1);
  expect(stdout + stderr).toContain(diagnostic);
});
