import { describe, expect, it } from 'vitest';
import { notePreview } from './note-preview';
import { renderMarkdown } from './markdown';

describe('notePreview', () => {
  it('retains interactive headings in the rendered Markdown', () => {
    const body = '# [Read the guide](https://example.com/guide)\n\nFollow the steps.';
    const preview = notePreview('legacy.md', body);
    expect(preview.title).toBe('legacy.md');
    expect(preview.body).toBe(body);
    expect(renderMarkdown(preview.body)).toContain('<a href="https://example.com/guide"');
  });

  it('retains reference links with definitions later in the document', () => {
    const body = '# [Guide]\n\n[Guide]: https://example.com/guide';
    const preview = notePreview('legacy.md', body);
    expect(preview).toEqual({ title: 'legacy.md', body });
    expect(renderMarkdown(preview.body)).toContain('<a href="https://example.com/guide"');
  });

  it('deduplicates only plain leading headings and preserves ordinary rules', () => {
    expect(notePreview('legacy.md', '# Plain heading\n\nBody')).toEqual({
      title: 'Plain heading', body: '\nBody',
    });
    const body = '---\n\nOrdinary prose\n\n---\n\nMore prose';
    expect(notePreview('legacy.md', body)).toEqual({ title: 'legacy.md', body });
    expect(notePreview('Review *this*', '# Review *this*\n\nBody').body).toBe('# Review *this*\n\nBody');
  });
});
