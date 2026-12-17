import { Marked, type RendererObject } from 'marked';

export const REPLY_IMAGE_REFERENCE = 'data-reply-image-reference';

// Centralised marked configuration for the renderer.
// Allowed links retain the attributes used by the app-level Link Open Gate.

const allowedLinkSchemes = new Set(['http', 'https', 'file', 'mailto']);

const renderer: RendererObject = {
  html(token): string {
    return escapeHtml(token.text);
  },
  text(token): string | false {
    // Marked treats text inside inline raw HTML blocks as already escaped.
    return 'escaped' in token && token.escaped ? escapeHtml(token.text) : false;
  },
  link(token): string {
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
  image(token): string {
    return escapeHtml(this.parser.parseInline(token.tokens, this.parser.textRenderer));
  },
};

const markdown = new Marked({ renderer });
const replyMarkdown = new Marked({
  renderer: {
    ...renderer,
    image(token) {
      const alt = escapeHtml(this.parser.parseInline(token.tokens, this.parser.textRenderer));
      return `<span ${REPLY_IMAGE_REFERENCE}="${escapeAttr(token.href)}"><span class="reply-markdown-alt">${alt}</span></span>`;
    },
  },
});

export interface RenderOptions {
  /** Treat single newlines as <br> (chat-style). Default false (CommonMark). */
  breaks?: boolean;
  /** Render inert placeholders for Agent Reply's scoped image reader. */
  replyImages?: boolean;
}

export function renderMarkdown(text: string, opts: RenderOptions = {}): string {
  return (opts.replyImages ? replyMarkdown : markdown).parse(text, {
    gfm: true,
    breaks: opts.breaks ?? false,
    async: false,
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const escapeAttr = escapeHtml;
