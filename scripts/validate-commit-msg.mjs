import { readFileSync } from 'node:fs';

const scissorsLine = '# ------------------------ >8 ------------------------';
const bypassSubject = /^(?:v\d+\.\d+\.\d+|Merge |Revert |(?:fixup|squash|amend)! )/;
const conventionalSubject = /^([a-z]+)(\([a-z0-9][a-z0-9._/-]*\))?: [a-z0-9]/;
const typesRequiringBody = new Set(['feat', 'fix', 'refactor', 'perf']);
const gitTrailer = /^[A-Za-z][A-Za-z0-9-]*:\s+\S/;
const coAuthorTrailer = /^Co-Authored-By:\s+.+\s+<[^>]+>$/;
const subjectLimit = 100;

export function validateCommitMessage(message, env = process.env) {
  const lines = message.split(/\r?\n/);
  const scissorsIndex = lines.indexOf(scissorsLine);
  const messageLines = (scissorsIndex === -1 ? lines : lines.slice(0, scissorsIndex))
    .filter((line) => !line.startsWith('#'));
  while (messageLines.length && !messageLines.at(-1).trim()) {
    messageLines.pop();
  }

  const [subject = '', separator, ...body] = messageLines;
  if (bypassSubject.test(subject)) return [];

  const errors = [];
  const subjectMatch = conventionalSubject.exec(subject);
  if (!subjectMatch) {
    errors.push('Subject must use a lowercase type, an optional lowercase scope using letters, digits, . _ / or - (starting with a letter or digit), and ": " followed by a lowercase letter or digit.');
  }
  if (subject.endsWith('.')) errors.push('Subject must not end with a period.');
  if ([...subject].length > subjectLimit) errors.push(`Subject must be at most ${subjectLimit} characters.`);
  if (separator !== undefined && separator !== '') {
    errors.push('Line 2 must be empty when the message has multiple lines.');
  }
  const type = subjectMatch?.[1];
  if (typesRequiringBody.has(type) && !body.some((line) => line.trim() && !gitTrailer.test(line))) {
    errors.push(`${type} commits require at least one non-empty body line other than a Git trailer.`);
  }
  const isAgent = Boolean(env.SHELF_SESSION || env.CLAUDECODE || env.CODEX_THREAD_ID || env.ANTIGRAVITY_AGENT);
  if (isAgent && !messageLines.some((line) => coAuthorTrailer.test(line))) {
    errors.push('Agent commits require a Co-Authored-By: Name <email> trailer.');
  }
  return errors;
}

export function checkCommitMessageFile(path, env) {
  const errors = validateCommitMessage(readFileSync(path, 'utf8'), env);
  if (!errors.length) return 0;

  console.error([
    ...errors.map((error) => `commit-msg: ${error}`),
    '',
    'Example:',
    'fix(parser): handle empty input',
    '',
    'Return an empty result when the input has no records.',
    '',
    'Co-Authored-By: Example Agent <agent@example.com>',
  ].join('\n'));
  return 1;
}
