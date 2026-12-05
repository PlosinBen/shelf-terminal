import { createHash, randomUUID } from 'node:crypto';
import { SKILL_EDITOR_MAIN_FILE } from '@shared/skill-editor';
import type { GitHubSkillPreview } from '@shared/skill-github-import';
import {
  assertSkillImportAvailable, assertSkillImportPath, importSkillFiles,
  isValidSkillName, parseSkillMeta, validateFrontmatterYaml,
} from './skills-store';

const MAX_FILES = 256;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_TREE_BYTES = 8 * 1024 * 1024;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;
const encodePath = (parts: string[]) => parts.map(encodeURIComponent).join('/');

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
}

function parseDirectoryUrl(input: unknown) {
  const match = typeof input === 'string' && input.trim().match(
    /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/tree\/([^/?#]+)\/(.+?)\/?$/i,
  );
  if (!match) throw new Error('Enter a public GitHub directory URL containing /tree/<ref>/<directory>.');
  const [, owner, repository, encodedRef, encodedDirectory] = match;
  let ref: string;
  let directory: string[];
  try {
    ref = decodeURIComponent(encodedRef);
    directory = encodedDirectory.split('/').map(decodeURIComponent);
  } catch {
    throw new Error('The GitHub URL contains invalid encoding.');
  }
  if (repository === '.' || repository === '..'
    || !ref.split('/').every(part => part && part !== '.' && part !== '..')
    || directory.some(part => !part || part === '.' || part === '..' || /[/\\?#\x00-\x1f]/.test(part))) {
    throw new Error('The GitHub URL contains an invalid ref or directory.');
  }
  return { repo: `${owner}/${repository}`, ref, directory };
}

async function readGitHub(url: string, limit: number, operationSignal: AbortSignal): Promise<Buffer> {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.any([operationSignal, AbortSignal.timeout(15_000)]),
    headers: { 'User-Agent': 'Shelf Skills Import' },
  }).catch(() => { throw new Error('Could not connect to GitHub. Check the link and try again.'); });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`GitHub returned HTTP ${response.status}. Check that the repository and directory are public and accessible.`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('GitHub response exceeds the import size limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks, bytes);
}

async function githubJson<T>(url: string, signal: AbortSignal): Promise<T> {
  return JSON.parse((await readGitHub(url, MAX_TREE_BYTES, signal)).toString('utf8')) as T;
}

async function readTree(api: string, sha: string, signal: AbortSignal, recursive = false): Promise<TreeEntry[]> {
  if (!SHA.test(sha)) throw new Error('GitHub returned an invalid tree reference.');
  const result = await githubJson<{ tree: TreeEntry[]; truncated: boolean }>(
    `${api}/git/trees/${sha}${recursive ? '?recursive=1' : ''}`,
    signal,
  );
  if (result.truncated || !Array.isArray(result.tree)) throw new Error('GitHub did not return a complete directory tree.');
  return result.tree;
}

function readManifest(entries: TreeEntry[]) {
  const seen = new Set<string>();
  const files = new Map<string, { sha: string; size: number; executable: boolean }>();
  const directories: string[] = [];
  let bytes = 0;
  if (entries.length > MAX_FILES) throw new Error(`A skill can contain at most ${MAX_FILES} files and directories.`);
  for (const entry of entries) {
    assertSkillImportPath(entry.path);
    const key = entry.path.normalize('NFD').toLowerCase();
    if (seen.has(key)) throw new Error(`Conflicting skill paths: ${entry.path}`);
    seen.add(key);
    if (entry.type === 'tree' && entry.mode === '040000' && entry.path !== SKILL_EDITOR_MAIN_FILE) {
      directories.push(entry.path);
      continue;
    }
    if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)
      || !SHA.test(entry.sha) || typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`Unsupported GitHub entry: ${entry.path}. Only regular files and directories can be imported.`);
    }
    bytes += entry.size;
    if (bytes > MAX_BYTES) throw new Error('The skill directory exceeds 20 MiB.');
    files.set(entry.path, { sha: entry.sha, size: entry.size, executable: entry.mode === '100755' });
  }
  if (!files.has(SKILL_EDITOR_MAIN_FILE)) throw new Error('The directory must contain a top-level SKILL.md.');
  return { files, directories };
}

async function preparePreview(input: unknown) {
  const { repo, ref, directory } = parseDirectoryUrl(input);
  const signal = AbortSignal.timeout(60_000);
  const api = `https://api.github.com/repos/${repo}`;
  const repository = await githubJson<{ private: boolean }>(api, signal);
  if (repository.private !== false) throw new Error('Only public GitHub repositories can be imported.');
  const commit = await githubJson<{ sha: string; commit: { tree: { sha: string } } }>(
    `${api}/commits/${encodeURIComponent(ref)}`,
    signal,
  );
  if (!SHA.test(commit.sha)) throw new Error('GitHub returned an invalid commit reference.');
  let treeSha = commit.commit.tree.sha;
  for (const part of directory) {
    const folder = (await readTree(api, treeSha, signal)).find(entry => entry.path === part && entry.type === 'tree');
    if (!folder) throw new Error('The GitHub URL does not point to a directory at this ref.');
    treeSha = folder.sha;
  }
  const { files, directories } = readManifest(await readTree(api, treeSha, signal, true));
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${commit.sha}/${encodePath(directory)}`;
  async function download(file: string, downloadSignal: AbortSignal) {
    const { sha, size, executable } = files.get(file)!;
    const contents = await readGitHub(`${rawUrl}/${encodePath(file.split('/'))}`, size, downloadSignal);
    const digest = createHash('sha1').update(`blob ${contents.length}\0`).update(contents).digest('hex');
    if (contents.length !== size || digest !== sha) throw new Error(`GitHub file did not match the previewed commit: ${file}`);
    return { contents, executable };
  }
  const instructions = await download(SKILL_EDITOR_MAIN_FILE, signal);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(instructions.contents);
  const yamlError = validateFrontmatterYaml(text);
  if (yamlError) throw new Error(yamlError);
  const { name, description } = parseSkillMeta(text);
  if (!name || !isValidSkillName(name)) throw new Error('SKILL.md must declare a lowercase kebab-case skill name.');
  assertSkillImportPath(name);

  const preview: GitHubSkillPreview = { id: randomUUID(), name, description, files: [...files.keys()].sort() };
  return {
    preview,
    expiresAt: Date.now() + PREVIEW_TTL_MS,
    async install() {
      assertSkillImportAvailable(name);
      const downloadSignal = AbortSignal.timeout(60_000);
      const contents = new Map([[SKILL_EDITOR_MAIN_FILE, instructions]]);
      for (const file of preview.files) {
        if (file !== SKILL_EDITOR_MAIN_FILE) contents.set(file, await download(file, downloadSignal));
      }
      await importSkillFiles(name, contents, directories);
      return name;
    },
  };
}

export function createGitHubSkillImporter() {
  type Snapshot = Awaited<ReturnType<typeof preparePreview>>;
  const pending = new WeakMap<object, Promise<Snapshot>>();
  return {
    async preview(sender: object, url: unknown): Promise<GitHubSkillPreview> {
      const request = preparePreview(url);
      pending.set(sender, request);
      try {
        return (await request).preview;
      } catch (error) {
        if (pending.get(sender) === request) pending.delete(sender);
        throw error;
      }
    },
    async install(sender: object, id: unknown): Promise<string> {
      const request = pending.get(sender);
      if (!request) throw new Error('Preview this GitHub directory again before importing.');
      const snapshot = await request;
      if (snapshot.preview.id !== id || snapshot.expiresAt <= Date.now() || pending.get(sender) !== request) {
        throw new Error('Preview this GitHub directory again before importing.');
      }
      pending.delete(sender);
      try {
        return await snapshot.install();
      } catch (error) {
        if (!pending.has(sender)) pending.set(sender, request);
        throw error;
      }
    },
  };
}
