import { describe, expect, it } from 'vitest';
import { classifyWebTabAddress } from './web-tab-address';

describe('Web tab address classification', () => {
  it.each([
    'file:///tmp/draft.md', 'FILE:///tmp/draft.md', '/abs/path.md', '~/draft.md',
    'C:\\docs\\a.md', 'C:/docs/a.md', './a.md', '../b.html', 'README.md',
    'docs/spec.md', 'README.markdown#L2C3-L4', 'docs/spec.HTM:2:3', '/tmp/image.png',
  ])('recognizes %s as a document path', url => {
    expect(classifyWebTabAddress(` ${url} `)).toEqual({ kind: 'document', url });
  });

  it.each(['kibana.corp.com', 'localhost:3000', 'example.com/page'])('normalizes %s to HTTPS', url => {
    expect(classifyWebTabAddress(url)).toEqual({ kind: 'web', url: `https://${url}` });
  });

  it.each(['https://example.com/README.md', 'http://127.0.0.1:8080/index.html'])('preserves the explicit Web URL %s', url => {
    expect(classifyWebTabAddress(url)).toEqual({ kind: 'web', url });
  });

  it('ignores empty submissions', () => {
    expect(classifyWebTabAddress('  ')).toBeNull();
  });
});
