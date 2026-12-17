import { marked, type Tokens } from 'marked';

// Centralised marked configuration for the renderer.
// Allowed links retain the attributes used by the app-level Link Open Gate.

const allowedLinkSchemes = new Set(['http', 'https', 'file', 'mailto']);

marked.use({
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(token.text);
    },
    text(token): string | false {
      // Marked treats text inside inline raw HTML blocks as already escaped.
      return 'escaped' in token && token.escaped ? escapeHtml(token.text) : false;
    },
    link(token: Tokens.Link): string {
      const normalizedHref = token.href.trim().replace(/[\s\p{Cc}]/gu, '');
      const scheme = /^([a-z][a-z\d+.-]*):/i.exec(normalizedHref)?.[1];
      if (scheme && !allowedLinkSchemes.has(scheme.toLowerCase())) {
        return escapeHtml(this.parser.parseInline(token.tokens, this.parser.textRenderer));
      }

      const text = this.parser.parseInline(token.tokens);
      const titleAttr = token.title ? ` title="${escapeAttr(token.title)}"` : '';
      const href = escapeAttr(token.href);
      return `<a href="${href}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
    image(token: Tokens.Image): string {
      return escapeHtml(this.parser.parseInline(token.tokens, this.parser.textRenderer));
    },
  },
});

export interface RenderOptions {
  /** Treat single newlines as <br> (chat-style). Default false (CommonMark). */
  breaks?: boolean;
}

export function renderMarkdown(text: string, opts: RenderOptions = {}): string {
  return marked.parse(text, {
    gfm: true,
    breaks: opts.breaks ?? false,
    async: false,
  }) as string;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const escapeAttr = escapeHtml;
