import { GIT_CHANGE_SECTIONS, GIT_COMMIT_DETAIL, type GitReviewRequest, type GitReviewResult, type GitReviewFile } from '@shared/git-review';
import type { ConnectorRuntime } from './runtime';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnLocalProcess } from './process';

const PATCH_BYTES = 256 * 1024;
const LIST_BYTES = 512 * 1024;
const DIAGNOSTIC_BYTES = 8192;
const PATCH_LINES = 4_000;
const TIMEOUT_MS = 15_000;
const CONFLICTS = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

type GitRuntime = Pick<ConnectorRuntime, 'spawnProcess' | 'isCurrentGeneration'> & Partial<Pick<ConnectorRuntime, 'config' | 'isConnected'>>;

// The target stops sending once head consumes the allowance. A nonce and exit
// code distinguish a complete Git response from an interrupted transport.
const LIMITED_GIT_SCRIPT = `
limit=$1
marker=$2
shift 2
(git "$@"; printf '\\000%s%s' "$marker" "$?") | head -c "$limit"
`;

class GitOutputLimit extends Error {}

function runGit(runtime: GitRuntime, cwd: string, args: readonly string[], deadline: number, limit = LIST_BYTES) {
  return new Promise<{ code: number; output: Buffer; diagnostic: string }>((resolve, reject) => {
    if (!runtime.isCurrentGeneration()) throw new Error('Connection changed.');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Git query timed out.');
    const gitArgs = ['--no-pager', '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args];
    const remote = runtime.config && runtime.config.type !== 'local';
    const marker = remote ? `\0SHELF_GIT_${randomBytes(16).toString('hex')}:` : '';
    const outputLimit = limit + (remote ? marker.length + 3 : 0);
    const child = runtime.spawnProcess({
      executable: remote ? 'sh' : 'git',
      cwd,
      args: remote ? ['-c', LIMITED_GIT_SCRIPT, 'shelf-git', String(outputLimit + 1), marker.slice(1), ...gitArgs] : gitArgs,
      requiredEnv: { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    });
    const output: Buffer[] = [];
    const diagnostic: Buffer[] = [];
    let bytes = 0;
    let diagnosticBytes = 0;
    let settled = false;
    const timer = setTimeout(() => fail(new Error('Git query timed out.')), remaining);

    function fail(error: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
      reject(error);
    }

    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    child.stderr.on('error', fail);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > outputLimit) return fail(new GitOutputLimit('Git output exceeds the preview limit.'));
      output.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      diagnosticBytes += chunk.length;
      if (diagnosticBytes > DIAGNOSTIC_BYTES) return fail(new GitOutputLimit('Git diagnostic output exceeds the preview limit.'));
      diagnostic.push(chunk);
    });
    child.on('close', code => {
      if (settled) return;
      if (!runtime.isCurrentGeneration()) return fail(new Error('Connection changed.'));
      if (code === null) return fail(new Error('Git process was interrupted.'));
      const data = Buffer.concat(output);
      const problems = Buffer.concat(diagnostic).toString('utf8');
      const trailer = remote ? data.lastIndexOf(marker) : data.length;
      if (data.length > outputLimit || trailer > limit || (trailer < 0 && data.length > limit)) {
        return fail(new GitOutputLimit('Git output exceeds the preview limit.'));
      }
      const exitCode = remote ? data.subarray(trailer + marker.length).toString('ascii') : String(code);
      if (trailer < 0 || !/^\d{1,3}$/.test(exitCode)) {
        return fail(new Error(problems.trim() || 'Git transport ended before the query completed.'));
      }
      settled = true;
      clearTimeout(timer);
      resolve({ code: Number(exitCode), output: data.subarray(0, trailer), diagnostic: problems });
    });
    child.stdin.end();
  });
}

function parseChanges(output: string): Extract<GitReviewResult, { kind: 'changes' }> {
  const [staged, conflicts, unstaged, untracked]: GitReviewFile[][] = GIT_CHANGE_SECTIONS.map(() => []);
  const fields = output.split('\0');
  for (let i = 0; i < fields.length - 1; i++) {
    const record = fields[i];
    const xy = record.slice(0, 2);
    const path = record.slice(3);
    const previousPath = /[RC]/.test(xy) ? fields[++i] : undefined;
    if (xy === '??') {
      untracked.push({ path, status: '?' });
    } else if (CONFLICTS.has(xy)) {
      conflicts.push({ path, status: xy });
    } else {
      if (xy[0] !== ' ') staged.push({ path, status: xy[0], previousPath });
      if (xy[1] !== ' ') unstaged.push({ path, status: xy[1], previousPath });
    }
  }
  return { kind: 'changes', sections: { Staged: staged, Conflicts: conflicts, Unstaged: unstaged, Untracked: untracked } };
}

function checkConnection(runtime: GitRuntime): Promise<boolean> {
  const pending = runtime.isConnected?.();
  if (!pending) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Git connection check timed out.')), TIMEOUT_MS);
    pending.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

const PATCH_OPTIONS = [
  '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '--word-diff=none',
  '--output-indicator-new=+', '--output-indicator-old=-', '--output-indicator-context= ',
];
const BINARY_PATCH = /^Binary files .* differ$/m;

async function compareRecreatedFile(before: Buffer, addedPatch: string, deadline: number) {
  if (before.includes(0) || BINARY_PATCH.test(addedPatch)) return null;
  const hunkStart = addedPatch.indexOf('\n@@ ');
  const lines = hunkStart < 0 ? [] : addedPatch.slice(hunkStart + 1).split('\n');
  const added = lines.filter(line => line.startsWith('+')).map(line => line.slice(1));
  const ending = added.length && !lines.includes('\\ No newline at end of file') ? '\n' : '';
  const directory = await mkdtemp(join(tmpdir(), 'shelf-git-review-'));
  try {
    await Promise.all([writeFile(join(directory, 'before'), before), writeFile(join(directory, 'after'), added.join('\n') + ending)]);
    const result = await runGit({ spawnProcess: spawnLocalProcess, isCurrentGeneration: () => true }, directory,
      ['diff', ...PATCH_OPTIONS, '--no-index', '--', 'before', 'after'], deadline, PATCH_BYTES);
    if (result.code > 1) throw new Error(result.diagnostic.trim() || 'Could not compare the recreated file.');
    const patch = result.output.toString('utf8');
    const start = patch.indexOf('\n@@ ');
    return start < 0 ? patch : patch.slice(start + 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function queryGitReview(runtime: GitRuntime, cwd: string, request: GitReviewRequest): Promise<GitReviewResult> {
  const deadline = Date.now() + TIMEOUT_MS;
  const notice = (message: string): GitReviewResult => ({ kind: 'notice', message });
  try {
    if (!await checkConnection(runtime)) return notice('Project connection is disconnected.');
    const root = await runGit(runtime, cwd, ['rev-parse', '--show-toplevel'], deadline);
    if (root.code !== 0 && /not a git repository|must be run in a work tree/.test(root.diagnostic)) {
      return notice('This project is outside a Git worktree.');
    }
    if (root.code !== 0) throw new Error(root.diagnostic.trim() || 'Could not open the Git worktree.');
    const worktree = root.output.toString('utf8').replace(/\r?\n$/, '');
    const gitBytes = async (args: string[], limit?: number, allowedCode = 0) => {
      const result = await runGit(runtime, worktree, args, deadline, limit);
      if (result.code !== 0 && result.code !== allowedCode) {
        throw new Error(result.diagnostic.trim() || 'Git query failed. Check the project connection and Git installation.');
      }
      return result.output;
    };
    const git = async (args: string[], limit?: number, allowedCode = 0) => (await gitBytes(args, limit, allowedCode)).toString('utf8');

    if (request.kind === 'changes') {
      return parseChanges(await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']));
    }
    if (request.kind === 'commits') {
      const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], undefined, 1);
      const output = head && await git(['log', '-30', '--decorate=short', '--format=%H%x00%h%x00%D%x00%s', '-z', 'HEAD', '--']);
      const fields = output.split('\0');
      const commits = [];
      for (let i = 0; i + 3 < fields.length; i += 4) {
        commits.push({ hash: fields[i], shortHash: fields[i + 1], refs: fields[i + 2], subject: fields[i + 3] });
      }
      return { kind: 'commits', commits };
    }

    const commit = request.commit;
    const emptyTree = async () => (await git(['hash-object', '-t', 'tree', '--stdin'])).trim();
    let commitBase: string | undefined;
    let message = '';
    if (commit !== undefined) {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('Invalid Git commit.');
      // Reading the commit header preserves the real parent at a shallow
      // boundary. Git then reports an unavailable object instead of a root diff.
      const object = await git(['cat-file', 'commit', commit]);
      const headerEnd = object.indexOf('\n\n');
      if (headerEnd === -1) throw new Error('Invalid Git commit object.');
      commitBase = /^parent ([a-f0-9]+)$/m.exec(object.slice(0, headerEnd))?.[1] ?? await emptyTree();
      if (request.kind === GIT_COMMIT_DETAIL) {
        // Match the log's UTF-8 conversion while retaining paragraph and trailer formatting.
        message = await git(['show', '-s', '--no-notes', '--no-show-signature', '--encoding=UTF-8', '--format=format:%B', commit, '--']);
      }
    }
    const commitDiff = ['diff', '--no-renames', ...PATCH_OPTIONS];
    if (request.kind === GIT_COMMIT_DETAIL && commitBase) {
      const fields = (await git([...commitDiff, '--name-status', '-z', commitBase, request.commit, '--'])).split('\0');
      const files = [];
      for (let i = 0; i + 1 < fields.length && fields[i]; i += 2) {
        files.push({ status: fields[i], path: fields[i + 1] });
      }
      return { kind: GIT_COMMIT_DETAIL, message, files };
    }

    if (request.kind !== 'diff') throw new Error('Invalid Git review request.');
    const { file, untracked } = request;
    const paths = [file.path, ...(file.previousPath === undefined ? [] : [file.previousPath])];
    if (paths.some(path => !path || path.startsWith('/') || path.includes('\0')
      || path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'))) {
      throw new Error('Invalid Git path.');
    }
    if (/^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|deno\.lock|flake\.lock|Pipfile\.lock|poetry\.lock|uv\.lock)$/i.test(file.path.split('/').at(-1) ?? '')) {
      return notice('Diff preview is skipped for lockfiles.');
    }

    const untrackedPath = async (excludeIgnored: boolean) => {
      const excludes = excludeIgnored ? ['--exclude-standard'] : [];
      return (await git(['ls-files', '--others', ...excludes, '-z', '--', file.path])) === file.path + '\0';
    };
    const addedPatch = () => git(['diff', ...PATCH_OPTIONS, '--no-index', '--', '/dev/null', './' + file.path], PATCH_BYTES, 1);
    let patch: string | null;
    if (commit && commitBase) {
      patch = await git([...commitDiff, '--patch', commitBase, commit, '--', ...paths], PATCH_BYTES);
    } else if (untracked) {
      // Require a currently untracked path before giving it to no-index, which
      // accepts filesystem paths outside the worktree when used without this check.
      if (!await untrackedPath(true)) return notice('This untracked file changed. Refresh Changes to update the list.');
      patch = await addedPatch();
    } else {
      const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], undefined, 1);
      const base = head.trim() || await emptyTree();
      patch = await git(['diff', ...PATCH_OPTIONS, '--find-renames', base, '--', ...paths], PATCH_BYTES);
      // Git diff consults the index even when comparing a tree to disk. A
      // staged removal can leave a recreated working file invisible to it.
      if (head && patch.includes('\ndeleted file mode ') && await untrackedPath(false)) {
        const before = await gitBytes(['cat-file', 'blob', `${base}:${file.previousPath ?? file.path}`], PATCH_BYTES);
        patch = await compareRecreatedFile(before, await addedPatch(), deadline);
      }
    }
    if (patch === null || BINARY_PATCH.test(patch)) return notice('Binary file diff preview is unavailable.');
    if (untracked && !/^@@ /m.test(patch)) return notice('New empty file.');
    if (!patch) return notice(commit ? 'No file differences in this commit.' : 'Current content matches the last commit.');
    if (patch.split('\n', PATCH_LINES + 1).length > PATCH_LINES) return notice('Diff exceeds the 4,000-line preview limit.');
    return { kind: 'diff', patch };
  } catch (error) {
    if (error instanceof GitOutputLimit && request.kind === 'diff') return notice('Diff exceeds the 256 KiB preview limit.');
    return notice(error instanceof Error ? error.message : 'Git query failed.');
  }
}
