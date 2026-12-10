import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';

const stylesDirectory = 'src/renderer/styles';
const spacingProperty = /^(?:(?:padding|margin)(?:-[\w-]+)?|(?:[a-z][\w-]*-)?gap)$/i;
const pixelSize = /^([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)px$/i;
const allowedPixels = new Set([-2, -1, 0, 1, 2]);
const cssFiles = readdirSync(stylesDirectory, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.css'))
  .map((entry) => join(stylesDirectory, entry.name))
  .sort();

for (const file of cssFiles) {
  const stylesheet = postcss.parse(readFileSync(file, 'utf8'), { from: file });

  stylesheet.walkDecls(spacingProperty, (declaration) => {
    valueParser(declaration.value).walk((token) => {
      if (token.type !== 'word') return;
      const match = pixelSize.exec(token.value);
      if (!match || allowedPixels.has(Number(match[1]))) return;

      console.error(
        `${file}:${declaration.source.start.line} ${declaration.prop} uses a literal pixel spacing value (${token.value}). Use a spacing token.`,
      );
      process.exitCode = 1;
    });
  });
}
