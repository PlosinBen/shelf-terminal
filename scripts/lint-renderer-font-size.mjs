import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';

const rendererDirectory = 'src/renderer';
const pixelSize = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?px$/i;
const cssFiles = readdirSync(rendererDirectory, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.css'))
  .map((entry) => relative('.', join(entry.parentPath, entry.name)))
  .sort();

for (const file of cssFiles) {
  const stylesheet = postcss.parse(readFileSync(file, 'utf8'), { from: file });

  stylesheet.walkDecls(/^font(?:-size)?$/i, (declaration) => {
    for (const token of valueParser(declaration.value).nodes) {
      // In the shorthand, a top-level slash introduces the optional line-height.
      if (token.type === 'div' && token.value === '/') break;
      if (token.type !== 'word' || !pixelSize.test(token.value)) continue;

      console.error(
        `${file}:${declaration.source.start.line} ${declaration.prop} uses a literal pixel font size (${token.value}). Use a font-size token.`,
      );
      process.exitCode = 1;
      break;
    }
  });
}
