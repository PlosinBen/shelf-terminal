import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorktreeProbe } from '../connector/worktree-probe';

const fixture = vi.hoisted(() => ({ root: '' }));
const connection = { type: 'local' } as const;
const project = { id: 'child', parentProjectId: 'root', get cwd() { return fixture.root; }, connection, featureNoteDir: '.agent/features' };
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ get: (id: string) => id === 'child' ? project : { id, cwd: fixture.root, connection } }),
}));
vi.mock('./reconcile', () => ({
  inspectWorktreeTarget: async () => {
    const runtime = {
      exec: async (cwd: string, command: string) => ({
        stdout: execFileSync('sh', ['-c', command], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
        stderr: '',
      }),
    };
    return { source: { identity: { checkoutPath: fixture.root } }, runtime, windows: false,
      probe: new WorktreeProbe(runtime, fixture.root, false) };
  },
}));

import { legacyCheckoutFiles, requireLegacyCheckoutFilesHandled } from './legacy-checkout-files';
import type { Project } from '@shared/projects';

const child = project as unknown as Project;
function git(...args: string[]) {
  return execFileSync('git', args, { cwd: fixture.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function file(relative: string) {
  const destination = path.join(fixture.root, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, 'synthetic');
}

describe.skipIf(process.platform === 'win32')('POSIX legacy checkout protection', () => {
  beforeEach(() => {
    fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-checkout-protection-'));
    git('init', '-q');
  });
  afterEach(() => fs.rmSync(fixture.root, { recursive: true, force: true }));

  it('inventories every local attachment inside the retired scope and excludes the Git index', async () => {
    file('.gitignore');
    fs.writeFileSync(path.join(fixture.root, '.gitignore'), '.agent/\n');
    file('.agent/features/README.md');
    git('add', '-f', '.agent/features/README.md');
    file('.agent/features/assets/diagram.png');
    file('.agent/features/work.md');
    file('.agent/elsewhere.txt');
    expect(await legacyCheckoutFiles(child)).toEqual(['.agent/features/assets/diagram.png', '.agent/features/work.md']);
    await expect(requireLegacyCheckoutFilesHandled(child)).rejects.toThrow('Preserve the original files and attachments');

    const previouslyConfirmed = await legacyCheckoutFiles(child);
    file('.agent/features/assets/another.html');
    await expect(requireLegacyCheckoutFilesHandled(child, previouslyConfirmed)).rejects.toThrow('Preserve the original files and attachments');
    await expect(requireLegacyCheckoutFilesHandled(child, await legacyCheckoutFiles(child))).resolves.toBeUndefined();
  });

  it('skips new checkouts and missing old directories', async () => {
    await expect(legacyCheckoutFiles(child)).resolves.toEqual([]);
    file('.agent/features/work.md');
    await expect(legacyCheckoutFiles({ ...child, featureNoteDir: undefined })).resolves.toEqual([]);
  });

  it('lists nested symlinks without traversing them and rejects a symlink at the saved scope', async () => {
    file('outside/work.md');
    fs.mkdirSync(path.join(fixture.root, '.agent/features'), { recursive: true });
    const scope = path.join(fixture.root, '.agent/features');
    fs.symlinkSync(path.join(fixture.root, 'outside'), path.join(scope, 'link'), 'dir');
    await expect(legacyCheckoutFiles(child)).resolves.toEqual(['.agent/features/link']);
    fs.renameSync(scope, scope + '-moved');
    fs.symlinkSync(path.join(fixture.root, 'outside'), scope, 'dir');
    await expect(legacyCheckoutFiles(child)).rejects.toThrow('Unable to verify');
  });

  it('fails closed for an inaccessible scope shape or unsafe persisted directory', async () => {
    file('.agent/features');
    await expect(legacyCheckoutFiles(child)).rejects.toThrow('Unable to verify');
    await expect(legacyCheckoutFiles({ ...child, featureNoteDir: '../outside' })).rejects.toThrow('Unable to verify');
  });
});
