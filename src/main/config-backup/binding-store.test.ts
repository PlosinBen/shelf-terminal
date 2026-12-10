import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BACKUP_BRANCH_PREFIX } from '@shared/config-backup';

let tmpDir: string;

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir },
}));

const { loadBinding, saveBinding, clearBinding, thisMachineBranchRef } = await import('./binding-store');

const bindingFile = () => path.join(tmpDir, 'config-backup.json');

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-config-backup-'));
});
afterEach(() => {
  if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('config-backup binding store', () => {
  it('unbound machine reads null (no file)', () => {
    expect(loadBinding()).toBeNull();
  });

  it('save then load round-trips remoteUrl + machineLabel', () => {
    saveBinding({ remoteUrl: 'git@github.com:me/backups.git', machineLabel: 'work-mac' });
    expect(loadBinding()).toEqual({ remoteUrl: 'git@github.com:me/backups.git', machineLabel: 'work-mac' });
  });

  it('trims inputs on save', () => {
    saveBinding({ remoteUrl: '  https://x/y.git  ', machineLabel: '  home  ' });
    expect(loadBinding()).toEqual({ remoteUrl: 'https://x/y.git', machineLabel: 'home' });
  });

  it('persists a partial setting verbatim (no validation — errors surface at Back up)', () => {
    saveBinding({ remoteUrl: 'x', machineLabel: '  ' });
    expect(loadBinding()).toEqual({ remoteUrl: 'x', machineLabel: '' });
  });

  it('both fields blank → clears the file (= no remote configured)', () => {
    saveBinding({ remoteUrl: 'x', machineLabel: 'y' });
    saveBinding({ remoteUrl: '   ', machineLabel: '' });
    expect(loadBinding()).toBeNull();
    expect(fs.existsSync(bindingFile())).toBe(false);
  });

  it('reads the unversioned payload and wraps it on the next save', () => {
    const payload = { remoteUrl: 'git@github.com:me/backups.git', machineLabel: 'work-mac' };
    const before = JSON.stringify(payload, null, 2);
    fs.writeFileSync(bindingFile(), before);
    expect(loadBinding()).toEqual(payload);
    expect(fs.readFileSync(bindingFile(), 'utf8')).toBe(before);

    saveBinding(payload);
    expect(JSON.parse(fs.readFileSync(bindingFile(), 'utf8'))).toEqual({ schemaVersion: 1, binding: payload });
    expect(loadBinding()).toEqual(payload);
    expect(fs.readdirSync(path.dirname(bindingFile()))).toEqual([path.basename(bindingFile())]);
  });

  it.each([
    ['future schema', '{"schemaVersion":42,"binding":null}', /unsupported schema version 42/],
    ['malformed JSON', 'not json', /JSON|token/i],
  ] as const)('preserves the file with %s', (_label, before, error) => {
    fs.writeFileSync(bindingFile(), before);
    expect(loadBinding()).toBeNull();
    expect(() => saveBinding({ remoteUrl: 'git@github.com:me/backups.git', machineLabel: 'work-mac' })).toThrow(error);
    expect(() => clearBinding()).toThrow(error);
    expect(fs.readFileSync(bindingFile(), 'utf8')).toBe(before);
  });

  it('wrong-shape JSON is treated as unbound', () => {
    fs.writeFileSync(bindingFile(), JSON.stringify({ remoteUrl: 42 }), 'utf-8');
    expect(loadBinding()).toBeNull();
  });

  it('clearBinding removes the file; missing file is a no-op', () => {
    saveBinding({ remoteUrl: 'x', machineLabel: 'y' });
    clearBinding();
    expect(loadBinding()).toBeNull();
    expect(() => clearBinding()).not.toThrow();
  });

  it('branch ref is derived from a stable app-instance-id and is prefixed + stable across calls', () => {
    const ref = thisMachineBranchRef();
    expect(ref.startsWith(BACKUP_BRANCH_PREFIX)).toBe(true);
    expect(thisMachineBranchRef()).toBe(ref); // stable within a machine
  });
});
