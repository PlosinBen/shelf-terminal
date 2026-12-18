const MAX_MATCH_LINES = 3;
const MAX_SNIPPET_LENGTH = 320;

function splitsSurrogatePair(text: string, boundary: number): boolean {
  return (text.codePointAt(boundary - 1) ?? 0) > 0xffff;
}

export function createNoteMatcher(phrase: string) {
  // Escape every pattern metacharacter. Match offsets refer to the original text,
  // including when case-insensitive matching pairs different Unicode characters.
  const literal = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const search = new RegExp(literal, 'giu');

  return (title: string, markdown: string) => {
    search.lastIndex = 0;
    const titleMatched = search.test(title);
    search.lastIndex = 0;
    const body: { line: number; text: string }[] = [];
    let line = 1;
    let lineStart = 0;
    let nextBreak = markdown.indexOf('\n');
    while (body.length < MAX_MATCH_LINES) {
      const match = search.exec(markdown);
      if (!match) break;
      while (nextBreak !== -1 && nextBreak < match.index) {
        line++;
        lineStart = nextBreak + 1;
        nextBreak = markdown.indexOf('\n', lineStart);
      }
      const lineEnd = nextBreak === -1 ? markdown.length : nextBreak;
      const contentEnd = nextBreak !== -1 && markdown[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;
      const matchEnd = Math.min(contentEnd, match.index + match[0].length);
      let snippetStart = Math.max(lineStart, matchEnd - MAX_SNIPPET_LENGTH,
        Math.min(match.index - 32, contentEnd - MAX_SNIPPET_LENGTH));
      let snippetEnd = Math.min(contentEnd, snippetStart + MAX_SNIPPET_LENGTH);
      if (splitsSurrogatePair(markdown, snippetStart)) snippetStart++;
      if (splitsSurrogatePair(markdown, snippetEnd)) snippetEnd--;
      body.push({ line, text: markdown.slice(snippetStart, snippetEnd) });
      if (nextBreak === -1) break;
      search.lastIndex = nextBreak + 1;
    }
    return { titleMatched, body };
  };
}
