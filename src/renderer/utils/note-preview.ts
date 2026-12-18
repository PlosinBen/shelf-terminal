import { JSON_SCHEMA, load } from 'js-yaml';
import { Lexer } from 'marked';

export function notePreview(storedTitle: string, markdown: string) {
  const envelope = markdown.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  let body = markdown;
  let metadataTitle = '';
  if (envelope) {
    try {
      const metadata = load(envelope[1], { schema: JSON_SCHEMA });
      if (metadata && typeof metadata === 'object' && !Array.isArray(metadata) && Object.keys(metadata).length) {
        body = markdown.slice(envelope[0].length);
        if ('title' in metadata && typeof metadata.title === 'string') metadataTitle = metadata.title.trim();
      }
    } catch {
      // Keep malformed metadata visible as Markdown.
    }
  }
  const heading = body.match(/^(?:[ \t]*\r?\n)* {0,3}#[ \t]+([^\r\n]+)(?:\r?\n|$)/);
  const headingText = heading?.[1].replace(/[ \t]+#+[ \t]*$/, '').trim();
  // Brackets may resolve against reference definitions later in the document.
  const headingTitle = headingText && !/[\[\]&]/.test(headingText) &&
    Lexer.lexInline(headingText).every(token => token.type === 'text' && token.raw === token.text)
    ? headingText : undefined;
  const filename = /\.(?:md|mdown|markdown)$/i.test(storedTitle);
  const title = (filename ? metadataTitle || headingTitle : '') || storedTitle || 'Untitled note';
  if (heading && headingTitle === title) body = body.slice(heading[0].length);
  return { title, body };
}
