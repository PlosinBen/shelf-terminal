import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryGitReview } from './git-review';
import { GIT_COMMIT_DETAIL, type GitReviewRequest } from '@shared/git-review';
import type { ProcessRequest } from './types';

let cwd: string;
const runtime = {
  spawnProcess: ({ executable, args, cwd }: ProcessRequest) => spawn(executable, args, { cwd }),
  isCurrentGeneration: () => true,
};
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Shelf', '-c', 'user.email=shelf@example.invalid', ...args], { cwd }).toString().trim();
const query = (request: GitReviewRequest) => queryGitReview(runtime, cwd, request);
const write = (name: string, content: string | Buffer) => writeFileSync(join(cwd, name), content);
const diff = (path: string, options: { commit?: string; untracked?: boolean } = {}) =>
  query({ kind: 'diff', file: { path, status: 'M' }, ...options });

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'shelf-test-git-review-'));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe('Git review', () => {
  it('shows the status sections and compares HEAD to disk through both tracked entries', async () => {
    git('init', '-b', 'main');
    write('file.txt', '10\n');
    git('add', '.');
    git('commit', '-m', 'initial');
    write('file.txt', '20\n');
    git('add', '.');
    write('file.txt', '30\n');
    write('untracked.txt', 'first\nsecond\n');
    expect(await query({ kind: 'changes' })).toMatchObject({
      kind: 'changes',
      sections: {
        Staged: [{ path: 'file.txt', status: 'M' }],
        Conflicts: [],
        Unstaged: [{ path: 'file.txt', status: 'M' }],
        Untracked: [{ path: 'untracked.txt', status: '?' }],
      },
    });
    expect(await diff('file.txt')).toMatchObject({ kind: 'diff', patch: expect.stringContaining('-10\n+30') });
    write('file.txt', '10\n');
    expect(await diff('file.txt')).toMatchObject({ kind: 'notice', message: expect.stringContaining('matches') });
    git('rm', '-f', 'file.txt');
    write('file.txt', '30\n');
    expect(await diff('file.txt')).toMatchObject({ kind: 'diff', patch: expect.stringContaining('-10\n+30') });
    expect(await diff('file.txt', { untracked: true })).toMatchObject({ kind: 'diff', patch: expect.stringContaining('\n+30') });
    expect(await diff('untracked.txt', { untracked: true })).toMatchObject({ kind: 'diff', patch: expect.stringContaining('+first\n+second') });
  });

  it('lists and compares root and merge commits against the same base', async () => {
    git('init', '-b', 'main');
    write('root.txt', 'root\n');
    git('add', '.');
    const rootMessage = 'root\n\nFirst paragraph\ncontinues here.\n\nSecond paragraph.\n\nSigned-off-by: Shelf <shelf@example.invalid>\n';
    git('commit', '--cleanup=verbatim', '-m', rootMessage);
    const root = git('rev-parse', 'HEAD');
    git('switch', '-c', 'side');
    write('side.txt', 'from side\n');
    git('add', '.');
    git('commit', '-m', 'side');
    const side = git('rev-parse', 'HEAD');
    git('switch', 'main');
    write('main.txt', 'from main\n');
    git('add', '.');
    git('commit', '-m', 'main');
    expect(await query({ kind: 'commits' })).toMatchObject({ commits: [{ subject: 'main' }, { hash: root }] });
    git('merge', '--no-ff', 'side', '-m', 'merge');
    const merge = git('rev-parse', 'HEAD');
    git('tag', 'merged');
    expect(await query({ kind: 'commits' })).toMatchObject({ commits: expect.arrayContaining([
      expect.objectContaining({ hash: merge, subject: 'merge', refs: expect.stringMatching(/HEAD.*main.*merged/) }),
    ]) });
    const list = await query({ kind: 'commits' });
    expect(list.kind === 'commits' && list.commits.find(commit => commit.hash === root)).toEqual({
      hash: root, shortHash: git('rev-parse', '--short', root), refs: '', subject: 'root',
    });
    expect(await query({ kind: GIT_COMMIT_DETAIL, commit: root })).toEqual({
      kind: GIT_COMMIT_DETAIL, message: rootMessage, files: [{ path: 'root.txt', status: 'A' }],
    });
    expect(await diff('root.txt', { commit: root })).toMatchObject({ patch: expect.stringContaining('+root') });
    expect(await query({ kind: GIT_COMMIT_DETAIL, commit: merge })).toEqual({
      kind: GIT_COMMIT_DETAIL, message: 'merge\n', files: [{ path: 'side.txt', status: 'A' }],
    });
    expect(await diff('side.txt', { commit: merge })).toMatchObject({ patch: expect.stringContaining('+from side') });
    expect(await diff('main.txt', { commit: merge })).toMatchObject({ kind: 'notice' });
    git('switch', 'side');
    expect(await query({ kind: 'commits' })).toMatchObject({ commits: [{ hash: side }, { hash: root }] });
  });

  it('preserves NUL-delimited paths and handles unborn HEAD, binary, and empty files', async () => {
    expect(await query({ kind: 'changes' })).toMatchObject({ kind: 'notice', message: expect.stringContaining('outside a Git worktree') });
    git('init');
    const literal = process.platform === 'win32' ? '- spaced.txt' : ':(glob)file\n.txt';
    write(literal, 'literal\n');
    git('add', '--', './' + literal);
    write('empty.txt', '');
    write('binary', Buffer.from([0, 2]));
    expect(await query({ kind: 'commits' })).toEqual({ kind: 'commits', commits: [] });
    expect(await query({ kind: 'changes' })).toMatchObject({ sections: { Staged: [{ path: literal }] } });
    expect(await diff(literal)).toMatchObject({ patch: expect.stringContaining('+literal') });
    expect(await diff('empty.txt', { untracked: true })).toEqual({ kind: 'notice', message: 'New empty file.' });
    expect(await diff('binary', { untracked: true })).toMatchObject({ message: expect.stringContaining('Binary') });
  });

  it('previews a small patch for a large package-lock.json in Changes and Commits', async () => {
    git('init', '-b', 'main');
    const path = 'package-lock.json';
    const lockfile = (version: string) => JSON.stringify({
      name: 'fixture',
      version,
      lockfileVersion: 3,
      packages: {
        '': { name: 'fixture', version },
        ...Object.fromEntries(Array.from({ length: 4_000 }, (_, index) =>
          [`node_modules/fixture-${index}`, { version: '1.0.0' }])),
      },
    }, null, 2) + '\n';
    const original = lockfile('3.1.0');
    expect(Buffer.byteLength(original)).toBeGreaterThan(256 * 1024);
    write(path, original);
    git('add', path);
    git('commit', '-m', 'Initial lockfile');
    write(path, lockfile('3.2.0'));
    const working = await diff(path);
    expect(working).toMatchObject({ kind: 'diff' });
    if (working.kind !== 'diff') throw new Error('Expected a lockfile patch');
    expect(working.patch.match(/^-(?!-).+"version": "3\.1\.0".*$/gm)).toHaveLength(2);
    expect(working.patch.match(/^\+(?!\+).+"version": "3\.2\.0".*$/gm)).toHaveLength(2);
    git('commit', '-am', 'Bump version');
    expect(await diff(path, { commit: git('rev-parse', 'HEAD') })).toEqual(working);
  });

  it('previews untracked text lockfiles and retains the binary, byte and line limits', async () => {
    git('init');
    write('yarn.lock', 'lock fixture\n');
    expect(await diff('yarn.lock', { untracked: true })).toMatchObject({ kind: 'diff', patch: expect.stringContaining('+lock fixture') });
    write('bun.lockb', Buffer.from([0, 2]));
    expect(await diff('bun.lockb', { untracked: true })).toMatchObject({ message: expect.stringContaining('Binary') });
    write('yarn.lock', 'x'.repeat(300_000));
    expect(await diff('yarn.lock', { untracked: true })).toMatchObject({ message: expect.stringContaining('256 KiB') });
    write('yarn.lock', 'x\n'.repeat(4_001));
    expect(await diff('yarn.lock', { untracked: true })).toMatchObject({ message: expect.stringContaining('4,000-line') });
  });

  it('keeps commit summaries available when the full message exceeds the query limit', async () => {
    git('init', '-b', 'main');
    write('message', `Short subject\n\n${'x'.repeat(512 * 1024)}\n`);
    git('commit', '--allow-empty', '-F', 'message');
    const commit = git('rev-parse', 'HEAD');
    expect(await query({ kind: 'commits' })).toMatchObject({ commits: [{ hash: commit, subject: 'Short subject' }] });
    expect(await query({ kind: GIT_COMMIT_DETAIL, commit })).toMatchObject({ kind: 'notice', message: expect.stringContaining('limit') });
  });

  it('keeps unresolved conflicts in their own section and compares them to HEAD', async () => {
    git('init', '-b', 'main');
    write('conflict.txt', 'base\n');
    git('add', '.');
    git('commit', '-m', 'base');
    git('switch', '-c', 'side');
    write('conflict.txt', 'side\n');
    git('commit', '-am', 'side');
    git('switch', 'main');
    write('conflict.txt', 'main\n');
    git('commit', '-am', 'main');
    expect(() => git('merge', 'side')).toThrow();
    expect(await query({ kind: 'changes' })).toMatchObject({
      kind: 'changes',
      sections: { Staged: [], Conflicts: [{ path: 'conflict.txt', status: 'UU' }], Unstaged: [], Untracked: [] },
    });
    expect(await diff('conflict.txt')).toMatchObject({ patch: expect.stringContaining('+<<<<<<< HEAD') });
  });

  it.skipIf(process.platform === 'win32')('bounds output on the target-side transport', async () => {
    git('init');
    write('large.txt', 'x'.repeat(300_000));
    const transmitted: number[] = [];
    const remote = {
      ...runtime,
      config: { type: 'wsl' as const, distro: 'test' },
      spawnProcess(request: ProcessRequest) {
        const child = runtime.spawnProcess(request);
        let bytes = 0;
        child.stdout.on('data', chunk => { bytes += chunk.length; });
        child.on('close', () => transmitted.push(bytes));
        return child;
      },
    };
    const request = { kind: 'diff', file: { path: 'large.txt', status: '?' }, untracked: true } as const;
    expect(await queryGitReview(remote, cwd, request)).toMatchObject({ message: expect.stringContaining('256 KiB') });
    write('large.txt', 'small\n');
    expect(await queryGitReview(remote, cwd, request)).toMatchObject({ patch: expect.stringContaining('+small') });
    expect(Math.max(...transmitted)).toBeLessThan(256 * 1024 + 100);
  });

  it('expires an outstanding transport and discards its output', async () => {
    vi.useFakeTimers();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    try {
      const pending = queryGitReview({ ...runtime, spawnProcess: () => child }, cwd, { kind: 'changes' });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toEqual({ kind: 'notice', message: 'Git query timed out.' });
      expect(child.killed).toBe(true);
    } finally {
      vi.useRealTimers();
      child.kill();
    }
  });
});
