export interface FileMention {
  start: number;
  end: number;
  query: string;
}

/** Whitespace opens a mention. Quotes let the path contain whitespace. */
export function fileMentionAt(input: string, start: number, end: number): FileMention | null {
  if (start !== end) return null;
  for (const match of input.matchAll(/(^|\s)@("(?:[^"\\\r\n]|\\[^\r\n])*"?|[^\s"@]*)/g)) {
    const tokenStart = match.index + match[1].length;
    const tokenEnd = match.index + match[0].length;
    if (start <= tokenStart || start > tokenEnd || input[tokenEnd] === '@') continue;
    const prefix = input.slice(tokenStart + 1, start);
    let query = prefix;
    if (prefix.startsWith('"')) {
      const quoted = prefix.endsWith('"') && prefix.length > 1 ? prefix : prefix + '"';
      try { query = JSON.parse(quoted); }
      catch { continue; }
    }
    if (/^\/|^~\/|^[a-z]:|(^|\/)\.\.($|\/)/i.test(query)) continue;
    return { start: tokenStart, end: tokenEnd, query };
  }
  return null;
}

export function completeFileMention(input: string, mention: FileMention, file: string) {
  const path = /[\s"\\@]/.test(file) ? JSON.stringify(file) : file;
  const suffix = input.slice(mention.end);
  const replacement = `@${path}${suffix ? '' : ' '}`;
  return {
    value: input.slice(0, mention.start) + replacement + suffix,
    caret: mention.start + replacement.length,
  };
}
