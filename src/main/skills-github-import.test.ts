import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  asset, githubApi, instructions, license, rawSkillUrl, skillBlob, skillEntries,
  skillResponses, skillTreeUrl, skillUrl,
} from '../../e2e/fixtures/github-skill';

let userData: string;
let responses: Record<string, string>;
const fetchGitHub = vi.fn(async (url: string) => new Response(responses[url] ?? null, { status: url in responses ? 200 : 404 }));

vi.mock('electron', () => ({ app: { getPath: () => userData } }));

const { createGitHubSkillImporter } = await import('./skills-github-import');
const skillPath = () => path.join(userData, 'skills', 'skills', 'frontend-design');

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-github-import-'));
  responses = { ...skillResponses };
  fetchGitHub.mockClear();
  vi.stubGlobal('fetch', fetchGitHub);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('GitHub skill import', () => {
  it('previews without writing and installs only the confirmed, pinned snapshot', async () => {
    const importer = createGitHubSkillImporter();
    const sender = {};
    const preview = await importer.preview(sender, skillUrl);
    expect(preview).toMatchObject({
      name: 'frontend-design', description: 'Interface design guidance',
      files: ['LICENSE.txt', 'SKILL.md', 'assets/sample.bin'],
    });
    expect(fs.readdirSync(userData)).toEqual([]);
    expect(fetchGitHub.mock.calls.map(([url]) => url)).not.toContain(`${rawSkillUrl}/LICENSE.txt`);
    await expect(importer.install({}, preview.id)).rejects.toThrow('Preview');
    delete responses[`${githubApi}/commits/main`];

    await expect(importer.install(sender, preview.id)).resolves.toBe(preview.name);
    expect(fs.readFileSync(path.join(skillPath(), 'SKILL.md'), 'utf8')).toBe(instructions);
    expect(fs.readFileSync(path.join(skillPath(), 'LICENSE.txt'), 'utf8')).toBe(license);
    expect(fs.readFileSync(path.join(skillPath(), 'assets/sample.bin'))).toEqual(Buffer.from(asset));
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(skillPath(), 'assets/sample.bin')).mode & 0o100).toBe(0o100);
    }
    await expect(importer.install(sender, preview.id)).rejects.toThrow('Preview');
  });

  it('keeps an existing skill intact when two confirmations race', async () => {
    const importer = createGitHubSkillImporter();
    const first = {};
    const second = {};
    const [a, b] = await Promise.all([importer.preview(first, skillUrl), importer.preview(second, skillUrl)]);
    const results = await Promise.allSettled([importer.install(first, a.id), importer.install(second, b.id)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejection = results.find(result => result.status === 'rejected');
    expect(rejection?.reason.message).toContain('already exists');
    expect(fs.readFileSync(path.join(skillPath(), 'LICENSE.txt'), 'utf8')).toBe(license);
    expect(fs.readdirSync(userData)).toEqual(['skills']);
  });

  it('does not leave a skill after a failed download and can retry the same snapshot', async () => {
    const importer = createGitHubSkillImporter();
    const sender = {};
    const { id } = await importer.preview(sender, skillUrl);
    responses[`${rawSkillUrl}/assets/sample.bin`] = 'bad';
    await expect(importer.install(sender, id)).rejects.toThrow('did not match');
    expect(fs.readdirSync(userData)).toEqual([]);
    responses[`${rawSkillUrl}/assets/sample.bin`] = asset;
    await expect(importer.install(sender, id)).resolves.toBe('frontend-design');
  });

  it('removes staging when a write fails during install', async () => {
    const importer = createGitHubSkillImporter();
    const sender = {};
    const { id } = await importer.preview(sender, skillUrl);
    const writeFile = vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error('write failed'));
    try {
      await expect(importer.install(sender, id)).rejects.toThrow('write failed');
      expect(fs.existsSync(skillPath())).toBe(false);
      expect(fs.readdirSync(userData)).toEqual(['skills']);
    } finally {
      writeFile.mockRestore();
    }
  });

  it('accepts an encoded slash in the ref and still downloads by commit', async () => {
    responses[`${githubApi}/commits/feature%2Fdesign`] = responses[`${githubApi}/commits/main`];
    delete responses[`${githubApi}/commits/main`];
    const importer = createGitHubSkillImporter();
    const sender = {};
    const { id } = await importer.preview(sender, skillUrl.replace('/main/', '/feature%2Fdesign/'));
    await expect(importer.install(sender, id)).resolves.toBe('frontend-design');
  });

  it.each([
    'https://other.example/example/skills/tree/main/skills/frontend-design',
    'https://github.com/example/skills/blob/main/SKILL.md',
    'https://github.com/example/skills/tree/main/skills/%2e%2e',
    'https://github.com/example/skills/tree/main/skills%2ffrontend-design',
  ])('rejects invalid source %s before making requests', async url => {
    await expect(createGitHubSkillImporter().preview({}, url)).rejects.toThrow('GitHub');
    expect(fetchGitHub).not.toHaveBeenCalled();
  });

  it('rejects a private repository or a truncated tree', async () => {
    const importer = createGitHubSkillImporter();
    responses[githubApi] = JSON.stringify({ private: true });
    await expect(importer.preview({}, skillUrl)).rejects.toThrow('public');
    responses[githubApi] = skillResponses[githubApi];
    responses[skillTreeUrl] = JSON.stringify({ tree: skillEntries, truncated: true });
    await expect(importer.preview({}, skillUrl)).rejects.toThrow('complete directory tree');
  });

  it.each([
    skillBlob('../outside', 'x'), skillBlob('a\\outside', 'x'), skillBlob('COM1.txt', 'x'),
    skillBlob('LICENSE.TXT', 'x'), skillBlob('.Disabled/state', 'x'),
    skillBlob('.locked', 'x'), skillBlob('.shelf-command.json', 'x'),
    { ...skillBlob('symlink', 'x'), mode: '120000' },
    { ...skillBlob('submodule', 'x'), type: 'commit', mode: '160000' },
  ])('rejects unsafe or unsupported tree entry $path', async entry => {
    responses[skillTreeUrl] = JSON.stringify({ tree: [...skillEntries, entry], truncated: false });
    await expect(createGitHubSkillImporter().preview({}, skillUrl)).rejects.toThrow(/reserved|conflicting|unsupported/i);
    expect(fs.readdirSync(userData)).toEqual([]);
  });

  it('rejects invalid instructions before showing the preview', async () => {
    const invalid = '---\nname: ../escape\n---\n';
    responses[skillTreeUrl] = JSON.stringify({ tree: [skillBlob('SKILL.md', invalid)], truncated: false });
    responses[`${rawSkillUrl}/SKILL.md`] = invalid;
    await expect(createGitHubSkillImporter().preview({}, skillUrl)).rejects.toThrow('kebab-case');
  });
});
