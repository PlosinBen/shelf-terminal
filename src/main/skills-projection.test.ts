import { SKILL_COMMAND_FILE, SKILL_COMMAND_TEMP_PREFIX } from '@shared/skill-commands';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import { execFileSync } from 'child_process';
import os from 'os';
import path from 'path';
import { SKILL_PROJECTION_BACKUP_SUFFIX, SKILL_PROJECTION_STAGING_SUFFIX } from '@shared/skill-projection-fs';

let userDataDir: string;
let homeDir: string;

vi.mock('electron', () => ({
  app: { getPath: () => userDataDir },
}));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, default: { ...actual, homedir: () => homeDir }, homedir: () => homeDir };
});

const { projectSkillsLocal, localSkillsTarget, listSkillFilesRel, hashSkillsTree, skillsSourceRoot } = await import('./skills-projection');
const { projectAppSkills } = await import('../../agent-server/providers/shared');
const { runCleanupSweep } = await import('../../agent-server/cleanup');
const { getAppInstanceId } = await import('./app-instance-id');

beforeEach(() => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-skproj-ud-'));
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-skproj-home-'));
});
afterEach(() => {
  runCleanupSweep('3.0.1', undefined, Date.now() + 2 * 86400_000);
  for (const d of [userDataDir, homeDir]) if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
});

function seedSourceSkill(name: string, body: string) {
  const dir = path.join(userDataDir, 'skills', 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), body);
  fs.mkdirSync(path.join(userDataDir, 'skills', '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'skills', '.claude-plugin', 'plugin.json'), '{"name":"shelf-skills"}');
}

function lockSourceSkill(name: string) {
  fs.writeFileSync(path.join(userDataDir, 'skills', 'skills', name, '.locked'), '');
}

function disableSourceSkill(name: string) {
  fs.writeFileSync(path.join(userDataDir, 'skills', 'skills', name, '.disabled'), '');
}

describe('getAppInstanceId', () => {
  it('generates a stable UUID persisted in userData', () => {
    const a = getAppInstanceId();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    // cached within the run; the file exists
    expect(fs.existsSync(path.join(userDataDir, 'app-instance-id'))).toBe(true);
    expect(getAppInstanceId()).toBe(a);
  });
});

describe('projectSkillsLocal', () => {
  it('mirrors the source tree onto ~/.shelf/apps/<id>/skills', () => {
    seedSourceSkill('kibana-connect', 'ssh to bastion');
    projectSkillsLocal('app-123');
    const dst = localSkillsTarget('app-123');
    expect(dst).toBe(path.join(homeDir, '.shelf', 'apps', 'app-123', 'skills'));
    expect(fs.readFileSync(path.join(dst, 'skills', 'kibana-connect', 'SKILL.md'), 'utf-8')).toBe('ssh to bastion');
    expect(fs.existsSync(path.join(dst, '.claude-plugin', 'plugin.json'))).toBe(true);
    // Touches the app lease so the startup sweep doesn't reclaim the just-
    // projected dir before the first heartbeat (cleanup.ts interaction).
    expect(fs.existsSync(path.join(homeDir, '.shelf', 'apps', 'app-123', '.heartbeat'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['direct write', 'rename replacement'] as const)('blocks %s through projected paths', (operation) => {
    seedSourceSkill('a', 'original');
    const source = path.join(skillsSourceRoot(), 'skills', 'a');
    fs.mkdirSync(path.join(source, 'references', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(source, 'references', 'nested', 'guide.md'), 'guide');
    expect(projectSkillsLocal('app-1')).toBe(true);
    const projected = path.join(localSkillsTarget('app-1'), 'skills', 'a');
    for (const rel of ['SKILL.md', 'references/nested/guide.md']) {
      const file = path.join(projected, rel);
      const original = fs.readFileSync(file, 'utf8');
      const tmp = path.join(homeDir, 'replacement');
      fs.writeFileSync(tmp, 'accidental edit');
      const edit = operation === 'direct write'
        ? () => fs.writeFileSync(file, 'accidental edit')
        : () => fs.renameSync(tmp, file);
      expect(edit).toThrow();
      expect(fs.readFileSync(file, 'utf8')).toBe(original);
    }
  });

  it.skipIf(process.platform === 'win32')('upgrades old copies, preserves script execution and reclaims expired leases', () => {
    seedSourceSkill('a', 'updated');
    const source = path.join(skillsSourceRoot(), 'skills', 'a');
    const script = path.join(source, 'run.sh');
    fs.writeFileSync(script, '#!/bin/sh\nprintf script-ok\n');
    const beforeModeChange = hashSkillsTree(skillsSourceRoot());
    fs.chmodSync(script, 0o755);
    expect(hashSkillsTree(skillsSourceRoot())).not.toBe(beforeModeChange);

    const outside = path.join(homeDir, 'outside');
    fs.writeFileSync(outside, 'external');
    const externalMode = fs.statSync(outside).mode;
    fs.symlinkSync(outside, path.join(source, 'external.md'));
    const projected = localSkillsTarget('app-1');
    fs.mkdirSync(projected, { recursive: true });
    fs.symlinkSync(outside, path.join(projected, 'legacy-link'));
    fs.linkSync(outside, path.join(projected, 'legacy-hard-link'));
    const staging = projected + SKILL_PROJECTION_STAGING_SUFFIX;
    fs.symlinkSync(path.dirname(outside), staging);

    expect(projectSkillsLocal('app-1')).toBe(true);
    const providerPath = path.join(homeDir, 'copilot', 'skills');
    expect(projectAppSkills('app-1', providerPath)).toBeNull();
    expect(execFileSync(path.join(providerPath, 'a', 'run.sh'), { encoding: 'utf8' })).toBe('script-ok');
    expect(fs.existsSync(path.join(providerPath, 'a', 'external.md'))).toBe(false);
    expect(fs.statSync(script).mode & 0o777).toBe(0o755);
    expect(fs.statSync(outside).mode).toBe(externalMode);

    const updates = path.join(source, 'SKILL.md');
    fs.writeFileSync(updates, 'next update');
    expect(projectSkillsLocal('app-1')).toBe(true);
    expect(fs.readFileSync(path.join(providerPath, 'a', 'SKILL.md'), 'utf8')).toBe('next update');
    expect(fs.statSync(path.join(providerPath, 'a', 'SKILL.md')).mode & 0o222).toBe(0);

    const now = Date.now();
    runCleanupSweep('3.0.1', undefined, now);
    expect(fs.existsSync(projected)).toBe(true);
    fs.mkdirSync(staging);
    fs.writeFileSync(path.join(staging, 'partial'), '');
    fs.chmodSync(staging, 0o555);
    const previous = projected + SKILL_PROJECTION_BACKUP_SUFFIX;
    fs.mkdirSync(previous);
    fs.writeFileSync(path.join(previous, 'SKILL.md'), 'abandoned previous copy', { mode: 0o444 });
    fs.chmodSync(previous, 0o555);
    runCleanupSweep('3.0.1', undefined, now + 2 * 86400_000);
    expect(fs.existsSync(path.dirname(projected))).toBe(false);
    expect(fs.readFileSync(outside, 'utf8')).toBe('external');
    expect(fs.statSync(outside).mode).toBe(externalMode);
  });

  it.skipIf(process.platform === 'win32').each(['rename', 'chmod'] as const)(
    'restores the read-only projection after a publish %s fails',
    (operation) => {
      seedSourceSkill('a', 'previous');
      expect(projectSkillsLocal('app-1')).toBe(true);
      const target = localSkillsTarget('app-1');
      const rel = path.join('skills', 'a', 'SKILL.md');
      seedSourceSkill('a', 'next');

      const rename = fs.renameSync;
      const chmod = fs.chmodSync;
      let injected = false;
      const failOnce = () => {
        if (injected) return;
        injected = true;
        throw new Error('injected publish failure');
      };
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (operation === 'rename' && from === target + SKILL_PROJECTION_STAGING_SUFFIX && to === target) failOnce();
        rename(from, to);
      });
      const chmodSpy = vi.spyOn(fs, 'chmodSync').mockImplementation((entry, mode) => {
        if (operation === 'chmod' && entry === target && !(Number(mode) & 0o222)) failOnce();
        chmod(entry, mode);
      });
      try {
        expect(projectSkillsLocal('app-1')).toBe(false);
        expect(injected).toBe(true);
        expect(fs.readFileSync(path.join(target, rel), 'utf8')).toBe('previous');
        expect(fs.statSync(target).mode & 0o222).toBe(0);
        expect(fs.statSync(path.join(target, rel)).mode & 0o222).toBe(0);
        expect(projectSkillsLocal('app-1')).toBe(true);
        expect(fs.readFileSync(path.join(target, rel), 'utf8')).toBe('next');
        expect(fs.existsSync(target + SKILL_PROJECTION_BACKUP_SUFFIX)).toBe(false);
        expect(fs.statSync(target).mode & 0o222).toBe(0);
      } finally {
        renameSpy.mockRestore();
        chmodSpy.mockRestore();
      }
    },
  );

  it('is a mirror: deletes vanish from the target on re-projection', () => {
    seedSourceSkill('a', 'A');
    seedSourceSkill('b', 'B');
    projectSkillsLocal('app-1');
    // remove `b` from source, re-project
    fs.rmSync(path.join(userDataDir, 'skills', 'skills', 'b'), { recursive: true, force: true });
    projectSkillsLocal('app-1');
    const dst = localSkillsTarget('app-1');
    expect(fs.existsSync(path.join(dst, 'skills', 'a'))).toBe(true);
    expect(fs.existsSync(path.join(dst, 'skills', 'b'))).toBe(false);
  });

  it('no-ops when there is no source', () => {
    expect(() => projectSkillsLocal('app-x')).not.toThrow();
    expect(fs.existsSync(localSkillsTarget('app-x'))).toBe(false);
  });

  it('excludes the main-only `.locked` marker from the projection', () => {
    seedSourceSkill('a', 'A');
    lockSourceSkill('a');
    projectSkillsLocal('app-1');
    const dst = localSkillsTarget('app-1');
    expect(fs.existsSync(path.join(dst, 'skills', 'a', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dst, 'skills', 'a', '.locked'))).toBe(false);
  });

  it('drops a DISABLED skill folder entirely; enabled siblings remain', () => {
    seedSourceSkill('a', 'A');
    seedSourceSkill('b', 'B');
    disableSourceSkill('b');
    projectSkillsLocal('app-1');
    const dst = localSkillsTarget('app-1');
    expect(fs.existsSync(path.join(dst, 'skills', 'a', 'SKILL.md'))).toBe(true);
    // whole `b` subtree gone — not just the marker
    expect(fs.existsSync(path.join(dst, 'skills', 'b'))).toBe(false);
  });

  it('re-enabling a skill restores it to the projection', () => {
    seedSourceSkill('b', 'B');
    disableSourceSkill('b');
    projectSkillsLocal('app-1');
    expect(fs.existsSync(path.join(localSkillsTarget('app-1'), 'skills', 'b'))).toBe(false);
    fs.rmSync(path.join(userDataDir, 'skills', 'skills', 'b', '.disabled'));
    projectSkillsLocal('app-1');
    expect(fs.existsSync(path.join(localSkillsTarget('app-1'), 'skills', 'b', 'SKILL.md'))).toBe(true);
  });
});

describe('listSkillFilesRel + hashSkillsTree', () => {
  it('lists POSIX-relative file paths, sorted', () => {
    seedSourceSkill('beta', 'B');
    seedSourceSkill('alpha', 'A');
    const rels = listSkillFilesRel(skillsSourceRoot());
    expect(rels).toContain('skills/alpha/SKILL.md');
    expect(rels).toContain('skills/beta/SKILL.md');
    expect(rels).toContain('.claude-plugin/plugin.json');
    expect([...rels]).toEqual([...rels].sort()); // sorted
  });

  it('hash is stable across calls and changes with content', () => {
    seedSourceSkill('a', 'A');
    const h1 = hashSkillsTree(skillsSourceRoot());
    expect(hashSkillsTree(skillsSourceRoot())).toBe(h1); // stable
    seedSourceSkill('a', 'A-edited');
    expect(hashSkillsTree(skillsSourceRoot())).not.toBe(h1); // content change perturbs
  });

  it('ignores the `.locked` marker — lock/unlock leaves the file list and hash invariant', () => {
    seedSourceSkill('a', 'A');
    const relsBefore = listSkillFilesRel(skillsSourceRoot());
    const h1 = hashSkillsTree(skillsSourceRoot());
    lockSourceSkill('a');
    // The marker must not appear in the listing (so it never transfers to a remote)
    expect(listSkillFilesRel(skillsSourceRoot())).toEqual(relsBefore);
    expect(listSkillFilesRel(skillsSourceRoot())).not.toContain('skills/a/.locked');
    // ...and must not perturb the content hash → no incidental remote re-sync.
    expect(hashSkillsTree(skillsSourceRoot())).toBe(h1);
  });

  it('DISABLING drops the skill from the listing AND changes the hash (opposite of lock)', () => {
    seedSourceSkill('a', 'A');
    seedSourceSkill('b', 'B');
    const h1 = hashSkillsTree(skillsSourceRoot());
    disableSourceSkill('b');
    const rels = listSkillFilesRel(skillsSourceRoot());
    // whole `b` subtree gone from the list, and the marker itself never appears
    expect(rels).toContain('skills/a/SKILL.md');
    expect(rels).not.toContain('skills/b/SKILL.md');
    expect(rels).not.toContain('skills/b/.disabled');
    // hash MUST change → `.synced` gate re-syncs the remote
    expect(hashSkillsTree(skillsSourceRoot())).not.toBe(h1);
  });
});

it('keeps command settings and staging files out of local/remote consumption and hash', () => {
  seedSourceSkill('a', 'A');
  const root = skillsSourceRoot();
  const hash = hashSkillsTree(root);
  const dir = path.join(root, 'skills', 'a');
  fs.writeFileSync(path.join(dir, SKILL_COMMAND_FILE), '{metadata}');
  fs.writeFileSync(path.join(dir, `${SKILL_COMMAND_TEMP_PREFIX}fixture`), 'partial');
  expect(hashSkillsTree(root)).toBe(hash);
  expect(listSkillFilesRel(root).some(rel => rel.includes(SKILL_COMMAND_FILE))).toBe(false);
  projectSkillsLocal('command-test');
  const projected = path.join(localSkillsTarget('command-test'), 'skills', 'a');
  expect(fs.existsSync(path.join(projected, SKILL_COMMAND_FILE))).toBe(false);
  expect(fs.readFileSync(path.join(projected, 'SKILL.md'), 'utf8')).toBe('A');
});
