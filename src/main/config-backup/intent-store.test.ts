import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Machine-local backup intent: the pre-tick set is our own choice, persisted to
 * <userData>/config-backup-intent.json — never re-derived from the remote.
 */

let userDataDir: string;

vi.mock('electron', () => ({
  app: { getPath: () => userDataDir },
}));

const { loadIntent, saveIntent } = await import('./intent-store');

const intentFile = () => path.join(userDataDir, 'config-backup-intent.json');

beforeEach(() => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-intent-'));
});
afterEach(() => {
  if (fs.existsSync(userDataDir)) fs.rmSync(userDataDir, { recursive: true, force: true });
});

describe('config-backup intent-store', () => {
  it('never backed up → []', () => {
    expect(loadIntent()).toEqual([]);
  });

  it('round-trips the chosen ids (deduped + sorted)', () => {
    saveIntent(['skill:beta', 'mcp:fs', 'skill:beta', 'skill:alpha']);
    expect(loadIntent()).toEqual(['mcp:fs', 'skill:alpha', 'skill:beta']);
  });

  it('reads the unversioned payload and wraps it on the next save', () => {
    const payload = ['mcp:fs', 'skill:alpha'];
    const before = JSON.stringify(payload, null, 2);
    fs.writeFileSync(intentFile(), before);
    expect(loadIntent()).toEqual(payload);
    expect(fs.readFileSync(intentFile(), 'utf8')).toBe(before);

    saveIntent(payload);
    expect(JSON.parse(fs.readFileSync(intentFile(), 'utf8'))).toEqual({ schemaVersion: 1, ids: payload });
    expect(loadIntent()).toEqual(payload);
    expect(fs.readdirSync(path.dirname(intentFile()))).toEqual([path.basename(intentFile())]);
  });

  it.each([
    ['future schema', '{"schemaVersion":42,"ids":null}', /unsupported schema version 42/],
    ['malformed JSON', 'not json', /JSON|token/i],
  ] as const)('preserves the file with %s', (_label, before, error) => {
    fs.writeFileSync(intentFile(), before);
    expect(loadIntent()).toEqual([]);
    expect(() => saveIntent(['mcp:fs', 'skill:alpha'])).toThrow(error);
    expect(fs.readFileSync(intentFile(), 'utf8')).toBe(before);
  });

  it('wrong shape (not a string array) → []', () => {
    fs.writeFileSync(intentFile(), JSON.stringify({ ids: ['skill:alpha'] }));
    expect(loadIntent()).toEqual([]);
  });
});
