import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const lintScript = fileURLToPath(new URL('./lint-renderer-spacing.mjs', import.meta.url));

function lintFixture(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'shelf-spacing-lint-'));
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

test('allows spacing tokens, micro adjustments and non-pixel values', () => {
  const result = lintFixture({
    'src/renderer/styles/tokens.css': ':root { --space-1: 4px; --space-4: 16px; }',
    'src/renderer/styles/agent.css': `
      /* .example { padding: 80px; } */
      .example {
        --row-gap: 20px;
        padding: 0 1px 2px var(--space-1);
        margin: -1px -2px auto 5%;
        margin-inline: 1em 2rem;
        gap: calc(var(--space-4) * 2 + 2px) 1ch;
        row-gap: 1vh;
        column-gap: 2vw /* 20px */;
        width: 100px;
        top: 12px;
        font-size: 14px;
      }
    `,
    'src/renderer/outside.css': '.example { padding: 20px; }',
  });

  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
});

test('reports literal pixels in spacing shorthand, logical properties and functions', () => {
  const file = join('src', 'renderer', 'styles', 'agent.css');
  const result = lintFixture({
    [file]: [
      '.a { padding: 0 4px; }',
      '.a { margin-inline-start: -8px; }',
      '@media (width > 400px) {',
      '  .a { row-gap: calc(var(--space-4) + 2.5PX); }',
      '  .a { column-gap: var(--space-2, 8px); }',
      '  .a { gap: 1e1px; }',
      '}',
    ].join('\n'),
  });

  expect(result.status).toBe(1);
  const errors = result.stderr.trim().split('\n');
  expect(errors).toHaveLength(5);
  expect(errors[0]).toContain(`${file}:1 padding uses a literal pixel spacing value (4px)`);
  expect(errors[1]).toContain(`${file}:2 margin-inline-start uses a literal pixel spacing value (-8px)`);
  expect(errors[2]).toContain(`${file}:4 row-gap uses a literal pixel spacing value (2.5PX)`);
  expect(errors[3]).toContain(`${file}:5 column-gap uses a literal pixel spacing value (8px)`);
  expect(errors[4]).toContain(`${file}:6 gap uses a literal pixel spacing value (1e1px)`);
});
