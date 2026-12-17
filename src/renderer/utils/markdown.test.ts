import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it.each([
    ['<img src=x onerror=alert(1)>', '&lt;img src=x onerror=alert(1)&gt;'],
    ['<script>alert(1)</script>', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['<svg onload=alert(1)>', '&lt;svg onload=alert(1)&gt;'],
    ['<style>body{display:none}</style>', '&lt;style&gt;body{display:none}&lt;/style&gt;'],
    ['<iframe src="about:blank"></iframe>', '&lt;iframe src=&quot;about:blank&quot;&gt;&lt;/iframe&gt;'],
    ['Inline <b>bold</b>', 'Inline &lt;b&gt;bold&lt;/b&gt;'],
    ['<dialog>', '&lt;dialog&gt;'],
    ['Array<string>', 'Array&lt;string&gt;'],
    ['Inline <pre>&lt;b&gt;</pre>', 'Inline &lt;pre&gt;&amp;lt;b&amp;gt;&lt;/pre&gt;'],
  ])('renders %s as literal text', (markdown, escaped) => {
    const html = renderMarkdown(markdown);
    expect(html).toContain(escaped);
    expect(html).not.toMatch(/<(?:img|script|svg|style|iframe|b|dialog|string)\b/i);
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,example',
    'vbscript:example',
    'custom:example',
  ])('renders the label of a %s link as plain text', (href) => {
    const html = renderMarkdown(`[**bad**](<${href}>)`);
    expect(html).toBe('<p>bad</p>\n');
  });

  it.each([
    'https://example.com',
    'http://localhost:3000',
    'file:///tmp/a.md',
    'mailto:a@b.com',
    './README.md',
    'docs/a.md',
    '/abs/path.md',
    '#section',
  ])('preserves the link opening attributes for %s', (href) => {
    expect(renderMarkdown(`[safe](${href})`)).toContain(
      `<a href="${href}" target="_blank" rel="noopener noreferrer">safe</a>`,
    );
  });

  it('renders Markdown images as escaped alternative text', () => {
    expect(renderMarkdown('![logo](https://evil.example/pixel.png)')).toBe('<p>logo</p>\n');
    expect(renderMarkdown('![<b> & logo](https://evil.example/pixel.png)')).toBe(
      '<p>&lt;b&gt; &amp; logo</p>\n',
    );
  });

  it('preserves GFM formatting and escapes HTML in code, task lists and tables', () => {
    const html = renderMarkdown([
      '# Heading',
      '',
      '**bold** *italic* `<inline>`',
      'next line',
      '',
      '```html',
      '<code>',
      '```',
      '',
      '- [x] <span>task</span>',
      '',
      '| Header |',
      '| --- |',
      '| <span>cell</span> |',
    ].join('\n'), { breaks: true });

    expect(html).toContain('<h1>Heading</h1>');
    expect(html).toContain('<strong>bold</strong> <em>italic</em> <code>&lt;inline&gt;</code><br>');
    expect(html).toContain('<pre><code class="language-html">&lt;code&gt;');
    expect(html).toContain('<ul>');
    expect(html).toMatch(/<li><input[^>]+type="checkbox"[^>]*>\s*&lt;span&gt;task&lt;\/span&gt;/);
    expect(html).toContain('<table>');
    expect(html).toContain('<td>&lt;span&gt;cell&lt;/span&gt;</td>');
    expect(html).not.toContain('<span>');
  });
});
