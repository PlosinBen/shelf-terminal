import { createHash } from 'node:crypto';

export const skillUrl = 'https://github.com/example/skills/tree/main/skills/frontend-design';
const commit = 'a'.repeat(40);
const rootTree = 'b'.repeat(40);
const skillsTree = 'c'.repeat(40);
const skillTree = 'd'.repeat(40);
const assetsTree = 'e'.repeat(40);
export const githubApi = 'https://api.github.com/repos/example/skills';
export const skillTreeUrl = `${githubApi}/git/trees/${skillTree}?recursive=1`;
export const rawSkillUrl = `https://raw.githubusercontent.com/example/skills/${commit}/skills/frontend-design`;
export const instructions = '---\nname: frontend-design\ndescription: Interface design guidance\n---\n\nDesign carefully.\n';
export const license = 'Example license text\n';
export const asset = '\0\x01\x7f';

export function skillBlob(path: string, body: string) {
  const size = Buffer.byteLength(body);
  const sha = createHash('sha1').update(`blob ${size}\0`).update(body).digest('hex');
  return { path, size, sha, type: 'blob', mode: '100644' };
}

const tree = (path: string, sha: string) => ({ path, sha, type: 'tree', mode: '040000' });
export const skillEntries = [
  skillBlob('SKILL.md', instructions), skillBlob('LICENSE.txt', license),
  tree('assets', assetsTree), { ...skillBlob('assets/sample.bin', asset), mode: '100755' },
];

export const skillResponses: Record<string, string> = {
  [githubApi]: JSON.stringify({ private: false }),
  [`${githubApi}/commits/main`]: JSON.stringify({ sha: commit, commit: { tree: { sha: rootTree } } }),
  [`${githubApi}/git/trees/${rootTree}`]: JSON.stringify({ tree: [tree('skills', skillsTree)], truncated: false }),
  [`${githubApi}/git/trees/${skillsTree}`]: JSON.stringify({ tree: [tree('frontend-design', skillTree)], truncated: false }),
  [skillTreeUrl]: JSON.stringify({ tree: skillEntries, truncated: false }),
  [`${rawSkillUrl}/SKILL.md`]: instructions,
  [`${rawSkillUrl}/LICENSE.txt`]: license,
  [`${rawSkillUrl}/assets/sample.bin`]: asset,
};
