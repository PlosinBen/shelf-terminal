import { describe, expect, it } from 'vitest';
import { createNoteMatcher } from './note-search';

describe('Note search snippets', () => {
  it('matches literal phrases in the title and Markdown and returns at most three distinct lines', () => {
    const match = createNoteMatcher('中文 *.md --space-3');
    expect(match('Run 中文 *.MD --space-3', [
      '中文 abc.md --space-3',
      'See 中文 *.MD --space-3 or 中文 *.md --space-3',
      '',
      '中文 *.md --space-3 # Notes',
      '中文 *.md --space-3',
      '中文 *.md --space-3',
    ].join('\r\n'))).toEqual({
      titleMatched: true,
      body: [
        { line: 2, text: 'See 中文 *.MD --space-3 or 中文 *.md --space-3' },
        { line: 4, text: '中文 *.md --space-3 # Notes' },
        { line: 5, text: '中文 *.md --space-3' },
      ],
    });
    expect(match('中文 *.MD --space-3', '中文 *.md  --space-3')).toEqual({ titleMatched: true, body: [] });
    expect(match('', '')).toEqual({ titleMatched: false, body: [] });
  });

  it('keeps the full hit in each bounded long-line snippet', () => {
    const phrase = 'A'.repeat(256);
    const match = createNoteMatcher(phrase);
    const padding = 'x'.repeat(4096);
    const { body } = match('', [phrase + padding, padding + phrase + padding, padding + phrase].join('\n'));
    expect(body.map(({ line }) => line)).toEqual([1, 2, 3]);
    for (const { text } of body) {
      expect(text).toHaveLength(320);
      expect(text).toContain(phrase);
    }
  });

  it.each([
    ['start', 'a'.repeat(50) + '🙂' + 'a'.repeat(31) + 'test' + 'x'.repeat(500)],
    ['end', 'test' + 'x'.repeat(315) + '🙂' + 'b'.repeat(200)],
  ])('keeps a Unicode surrogate pair whole at the snippet %s', (_boundary, source) => {
    const { body } = createNoteMatcher('test')('', `First line\r\n${source}`);
    expect(body).toHaveLength(1);
    const [{ line, text }] = body;
    expect(line).toBe(2);
    // In Unicode mode this range matches only unpaired surrogate code units.
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(text).toContain('test');
    expect(source).toContain(text);
    expect(text.length).toBeLessThanOrEqual(320);
  });

  it('preserves query whitespace and locates a multiline phrase at its starting line', () => {
    const match = createNoteMatcher(' Shared\r\nNote ');
    expect(match('', '\n Shared\r\nNote \n')).toEqual({ titleMatched: false, body: [{ line: 2, text: ' Shared' }] });
    expect(match('', '\nShared\r\nNote \n').body).toEqual([]);
  });
});
