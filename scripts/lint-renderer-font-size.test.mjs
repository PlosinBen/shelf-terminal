import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const lintScript = fileURLToPath(new URL('./lint-renderer-font-size.mjs', import.meta.url));

function lintFixture(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'shelf-font-lint-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      const file = join(cwd, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    return spawnSync(process.execPath, [lintScript], { cwd, encoding: 'utf8' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('reports literal pixel sizes in declarations and shorthand with file and line', () => {
  const result = lintFixture({
    'src/renderer/nested/bad.css': [
      '.a { font-size: 14px; }',
      '@media (width > 400px) {',
      '  .b {',
      '    font: italic 600',
      '      12.5PX /* size */ / 21px sans-serif;',
      '  }',
      '}',
    ].join('\n'),
  });

  expect(result.status).toBe(1);
  const errors = result.stderr.trim().split('\n');
  const file = join('src', 'renderer', 'nested', 'bad.css');
  expect(errors).toHaveLength(2);
  expect(errors[0]).toContain(`${file}:1 font-size`);
  expect(errors[0]).toContain('(14px)');
  expect(errors[1]).toContain(`${file}:4 font`);
  expect(errors[1]).toContain('(12.5PX)');
});

test('allows tokens, inheritance and pixel line heights and scans only renderer CSS', () => {
  const result = lintFixture({
    'src/renderer/styles/tokens.css': ':root { --text-base: 14px; }',
    'src/renderer/styles/good.css': `
      /* font-size: 14px */
      .a { font-size: var(--text-base); width: 14px; line-height: 21px; }
      .b { font: inherit; font-size: inherit; }
      .c { font: var(--text-base)/21px sans-serif; }
      .d { font: medium / 21px "14px"; }
    `,
    'src/renderer/fixture.ts': '.a { font-size: 14px; }',
    'src/other/bad.css': '.a { font-size: 14px; }',
  });

  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
});
