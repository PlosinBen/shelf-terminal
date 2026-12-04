import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { listMentionFiles, matchMentionFiles } from './file-mentions';

test('ranks exact basenames, then prefixes and substrings within the requested directory', () => {
  const files = ['other/note', 'docs/footnote', 'docs/notes', 'docs/note', 'docs2/note'];
  expect(matchMentionFiles(files, 'DOCS/note')).toEqual(['docs/note', 'docs/notes', 'docs/footnote']);
  expect(matchMentionFiles(files, 'note').slice(0, 3)).toEqual(['docs/note', 'docs2/note', 'other/note']);
});

test('enumerates the supplied cwd locally and through the remote connector command', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'shelf-mentions-'));
  const cwd = path.join(root, 'child worktree');
  try {
    await mkdir(path.join(cwd, '.git'), { recursive: true });
    await writeFile(path.join(root, 'parent.txt'), '');
    await writeFile(path.join(cwd, '.git', 'internal'), '');
    await writeFile(path.join(cwd, '中文 file.txt'), '');
    expect(await listMentionFiles(cwd)).toEqual(['中文 file.txt']);
    if (process.platform !== 'win32') {
      const exec = promisify(execFile);
      expect(await listMentionFiles(cwd, {
        exec: (target, command) => exec('sh', ['-c', command], { cwd: target }),
      })).toEqual(['中文 file.txt']);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
