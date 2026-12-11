import { describe, expect, it } from 'vitest';
import { validateCommitMessage } from './validate-commit-msg.mjs';

describe('validateCommitMessage', () => {
  it.each([
    'feat(api.v2/internal_scope-1): add endpoint\n\nExpose the cached result.',
    'ci: 2 runner updates',
    'deps: update electron',
    'docs: explain configuration',
    'test: cover startup',
    'chore: tidy scripts',
    'chore: ' + 'a'.repeat(93),
    'chore: update attribution\n\nCo-Authored-By: Example <example@example.com>',
  ])('accepts %j', (message) => {
    expect(validateCommitMessage(message)).toEqual([]);
  });

  it.each([
    ['', 'Subject must use a lowercase type'],
    ['update parser', 'Subject must use a lowercase type'],
    ['Fix: update parser', 'Subject must use a lowercase type'],
    ['fix: Update parser', 'Subject must use a lowercase type'],
    ['chore(-api): update parser', 'Subject must use a lowercase type'],
    ['chore(API): update parser', 'Subject must use a lowercase type'],
    ['chore: update parser.', 'Subject must not end with a period'],
    ['chore: ' + 'a'.repeat(94), 'Subject must be at most 100 characters'],
    ['docs: update notes\nDetails', 'Line 2 must be empty'],
    ['docs: update notes\n \nDetails', 'Line 2 must be empty'],
  ])('rejects %j', (message, error) => {
    expect(validateCommitMessage(message)).toEqual([expect.stringContaining(error)]);
  });

  it.each(['v3.0.1', 'v3.0.1-rc.2', 'Merge branch main', 'Revert "change"', 'fixup! change', 'squash! change', 'amend! change'])(
    'bypasses all checks for %j',
    (subject) => {
      expect(validateCommitMessage(`${subject}\nNo separator.`)).toEqual([]);
    },
  );

  it.each(['feat', 'fix', 'refactor', 'perf'])('requires prose in the body for %s', (type) => {
    const subject = `${type}(parser): update input handling`;
    const error = expect.stringContaining(`${type} commits require at least one non-empty body line`);
    expect(validateCommitMessage(subject)).toEqual([error]);
    expect(validateCommitMessage(`${subject}\n\n  \nCo-Authored-By: Example <example@example.com>\nSigned-off-by: Example`)).toEqual([error]);
    expect(validateCommitMessage(`${subject}\n\nHandle empty input.\n\nCo-Authored-By: Example <example@example.com>`)).toEqual([]);
  });

  it('strips comments and trailing blank lines', () => {
    expect(validateCommitMessage('# template\r\nchore: clean up\r\n# Git status\r\n \r\n')).toEqual([]);
  });

  it('ignores every line after the exact scissors marker', () => {
    const cut = '# ------------------------ >8 ------------------------';
    expect(validateCommitMessage(`chore: clean up\n${cut}\nWould otherwise violate line 2.`)).toEqual([]);
    expect(validateCommitMessage(`fix: clean up\n\n# Not a body line\n${cut}\nSome prose after the cut.`))
      .toEqual([expect.stringContaining('fix commits require at least one non-empty body line')]);
  });

  it('reports multiple violations together', () => {
    expect(validateCommitMessage('Update parser.\nDetails')).toEqual([
      expect.stringContaining('Subject must use a lowercase type'),
      expect.stringContaining('Subject must not end with a period'),
      expect.stringContaining('Line 2 must be empty'),
    ]);
  });
});
