import { expect, test } from 'vitest';
import { completeFileMention, fileMentionAt } from './file-mention';

test('replaces only the mention under the caret, including its suffix', () => {
  const draft = 'before @old @docs/reZZ after';
  const caret = draft.indexOf('ZZ');
  const mention = fileMentionAt(draft, caret, caret)!;
  expect(mention.query).toBe('docs/re');
  const value = 'before @old @"docs/report 1.md" after';
  expect(completeFileMention(draft, mention, 'docs/report 1.md')).toEqual({ value, caret: value.indexOf(' after') });
});

test('supports quoted path searches and leaves email addresses and handles with embedded @ alone', () => {
  const query = 'Look at @"docs/中文 檔';
  expect(fileMentionAt(query, query.length, query.length)?.query).toBe('docs/中文 檔');
  for (const value of ['mail@example.com', 'https://x/@handle', '@someone@example.com', '@@handle', '@../file']) {
    expect(fileMentionAt(value, value.length, value.length)).toBeNull();
  }
  expect(fileMentionAt('@path', 1, 3)).toBeNull();
});
