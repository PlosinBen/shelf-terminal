import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('electron', () => ({ app: { getPath: () => root } }));
const { compareItem, payloadReader } = await import('./comparison');

let root: string;
let before: string;
let after: string;
const skill = { kind: 'skill', name: 'example' } as const;
const mcp = { kind: 'mcp', name: 'docs' } as const;

function write(directory: string, file: string, value: string | Buffer): void {
  const target = path.join(directory, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, value);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-backup-comparison-'));
  before = path.join(root, 'before');
  after = path.join(root, 'after');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('portable item comparison', () => {
  it('compares relative paths and bytes and ignores local control markers', () => {
    write(after, 'skills/example/SKILL.md', 'alpha');
    const compare = (preview = false) => compareItem(skill, payloadReader(before), payloadReader(after), 'backup', preview);
    expect(compare().comparison.status).toBe('new');
    write(before, 'skills/example/SKILL.md', 'alpha');
    write(before, 'skills/example/.locked', 'local marker');
    write(after, 'skills/example/.disabled', '');
    const same = compare().comparison;
    expect(same.status).toBe('unchanged');
    write(before, 'skills/example/removed.txt', 'removed');
    write(after, 'skills/example/added.txt', 'added');
    write(after, 'skills/example/SKILL.md', 'changed');
    const changed = compare(true);
    expect(changed.comparison.status).toBe('modified');
    expect(changed.comparison.revision).not.toBe(same.revision);
    expect(changed.comparison.revision).toBe(compare().comparison.revision);
    expect(changed.diff?.files).toEqual(expect.arrayContaining([
      { path: 'SKILL.md', change: 'modified', before: 'alpha', after: 'changed' },
      { path: 'removed.txt', change: 'removed', before: 'removed', after: undefined },
      { path: 'added.txt', change: 'added', before: undefined, after: 'added' },
    ]));
  });

  it('isolates MCP comparison to one server and masks authored values before serializing', () => {
    write(before, 'mcp-servers.json', JSON.stringify({
      docs: { type: 'http', headers: { Authorization: 'before-secret' }, url: 'https://before-secret' },
      ignored: { type: 'stdio', command: 'other-secret' },
    }));
    write(after, 'mcp-servers.json', JSON.stringify({
      docs: { url: 'https://before-secret', headers: { Authorization: 'before-secret' }, type: 'http' },
    }));
    const compare = () => compareItem(mcp, payloadReader(before), payloadReader(after), 'import', true);
    expect(compare().comparison.status).toBe('unchanged');
    write(after, 'mcp-servers.json', JSON.stringify({
      docs: { type: 'stdio', command: 'after-secret', args: ['arg-secret'], custom: 'custom-secret' },
    }));
    const result = compare();
    expect(result.comparison.status).toBe('modified');
    expect(result.diff?.files).toHaveLength(1);
    expect(JSON.stringify(result)).toContain('[redacted]');
    expect(JSON.stringify(result)).not.toContain('secret');
    write(after, 'mcp-servers.json', JSON.stringify({
      docs: { type: 'http', headers: { Authorization: 'different-secret' }, url: 'https://before-secret' },
    }));
    expect(compare().diff?.files[0]).toMatchObject({
      before: expect.stringContaining('[redacted — before]'),
      after: expect.stringContaining('[redacted — after]'),
    });
    expect(JSON.stringify(compare())).not.toContain('secret');
    write(before, 'mcp-servers.json', '{ malformed');
    expect(compare()).toMatchObject({ comparison: { status: 'unknown' } });
    expect(compare().comparison.revision).toBeUndefined();
  });

  it('keeps binary and oversized file changes while bounding preview bytes and entries', () => {
    write(after, 'skills/example/00-binary', Buffer.from([0, 255]));
    write(after, 'skills/example/01-large', 'a'.repeat(128 * 1024));
    for (let i = 2; i < 105; i++) write(after, `skills/example/item-${i}.txt`, 'text');
    const { comparison, diff } = compareItem(skill, payloadReader(before), payloadReader(after), 'backup', true);
    expect(comparison.status).toBe('new');
    expect(diff?.truncated).toBe(true);
    expect(diff?.files).toHaveLength(100);
    expect(diff?.files[0]).toMatchObject({ path: '00-binary', change: 'added', after: undefined });
    expect(diff?.files[1]).toMatchObject({ path: '01-large', change: 'added', after: undefined });
  });

  it.skipIf(process.platform === 'win32')('reports changes to the portable executable bit', () => {
    const file = 'skills/example/run.sh';
    write(before, file, '#!/bin/sh');
    write(after, file, '#!/bin/sh');
    fs.chmodSync(path.join(before, file), 0o644);
    fs.chmodSync(path.join(after, file), 0o755);
    const result = compareItem(skill, payloadReader(before), payloadReader(after), 'backup', true);
    expect(result.comparison.status).toBe('modified');
    expect(result.diff?.files).toMatchObject([
      { path: 'run.sh', change: 'modified', executable: { before: false, after: true } },
    ]);
  });

  it('reports unsupported destination entries as unknown instead of missing', () => {
    write(after, 'skills/example/SKILL.md', 'text');
    fs.mkdirSync(path.join(before, 'skills'), { recursive: true });
    fs.symlinkSync(path.join(after, 'skills', 'example'), path.join(before, 'skills', 'example'), 'dir');
    expect(compareItem(skill, payloadReader(before), payloadReader(after), 'backup').comparison)
      .toMatchObject({ status: 'unknown' });
  });
});
