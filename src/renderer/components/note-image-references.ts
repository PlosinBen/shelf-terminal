import { Marked } from 'marked';

const markdown = new Marked();
const imagePrefix = './images/';

function filenameFor(href: string) {
  if (!href.startsWith(imagePrefix)) return null;
  try {
    const filename = decodeURIComponent(href.slice(imagePrefix.length));
    return filename && filename !== '.' && filename !== '..' && !/[/\\\u0000]/u.test(filename) ? filename : null;
  } catch {
    return null;
  }
}

export function noteImageReference(filename: string) {
  const href = encodeURIComponent(filename).replace(/[()]/g, char => char === '(' ? '%28' : '%29');
  return `![](${imagePrefix}${href})`;
}

export function noteImageLinks(body: string) {
  const names = new Set<string>();
  let hasExternal = false;
  markdown.walkTokens(markdown.lexer(body), token => {
    if (token.type !== 'image') return;
    const filename = filenameFor(token.href);
    if (filename) names.add(filename);
    else hasExternal = true;
  });
  return { names, hasExternal };
}

export function unlinkNoteImage(body: string, filename: string): string | null {
  const spellings = new Map<string, number>();
  markdown.walkTokens(markdown.lexer(body), token => {
    if (token.type === 'image' && filenameFor(token.href) === filename) {
      spellings.set(token.raw, (spellings.get(token.raw) ?? 0) + 1);
    }
  });
  let next = body;
  for (const [raw, count] of spellings) {
    const pieces = next.split(raw);
    // An identical spelling can occur in a code block or an escaped example.
    if (pieces.length - 1 !== count) return null;
    next = pieces.join('');
  }
  return noteImageLinks(next).names.has(filename) ? null : next;
}
