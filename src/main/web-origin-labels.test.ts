import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listOriginLabels, setOriginLabel } from './web-origin-labels';

let directory: string;
vi.mock('electron', () => ({ app: { getPath: () => directory } }));

const origin = 'https://argocd.example.test';
const labelsPath = () => path.join(directory, 'web-origin-labels.json');

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-web-labels-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('Web origin labels', () => {
  it('reads an absent file as empty and persists canonical origins and trimmed names', () => {
    expect(listOriginLabels()).toEqual({});
    expect(fs.readdirSync(directory)).toEqual([]);
    expect(setOriginLabel('https://ARGOCD.example.test:443/settings', '  ArgoCD  ')).toEqual({ [origin]: 'ArgoCD' });
    expect(JSON.parse(fs.readFileSync(labelsPath(), 'utf8'))).toEqual({
      schemaVersion: 1,
      labels: { [origin]: 'ArgoCD' },
    });
    expect(listOriginLabels()).toEqual({ [origin]: 'ArgoCD' });
  });

  it('clears one entry with whitespace, preserving other entries', () => {
    const other = 'http://other.example.test:9000';
    setOriginLabel(origin, 'ArgoCD');
    setOriginLabel(other, 'Other');
    setOriginLabel(origin, '  ');
    expect(listOriginLabels()).toEqual({ [other]: 'Other' });
  });

  it('rejects invalid inputs without creating a file', () => {
    expect(() => setOriginLabel('not-an-origin', 'Name')).toThrow('Invalid Web origin');
    expect(() => setOriginLabel('file:///settings', 'Name')).toThrow('Invalid Web origin');
    expect(() => setOriginLabel(origin, null)).toThrow('Display name must be text');
    expect(() => setOriginLabel(origin, 'x'.repeat(81))).toThrow('at most 80 characters');
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('preserves the last saved names and removes the temporary file if atomic replacement fails', () => {
    setOriginLabel(origin, 'ArgoCD');
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('replacement failed');
    });
    expect(() => setOriginLabel(origin, 'New name')).toThrow('replacement failed');
    expect(rename).toHaveBeenCalledWith(expect.stringMatching(/\.tmp$/), labelsPath());
    expect(listOriginLabels()).toEqual({ [origin]: 'ArgoCD' });
    expect(fs.readdirSync(directory)).toEqual(['web-origin-labels.json']);
  });
});
