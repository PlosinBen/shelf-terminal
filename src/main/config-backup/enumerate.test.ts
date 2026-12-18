import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

let userData: string;
vi.mock('electron', () => ({ app: { getPath: () => userData } }));

const { enumerateLiveInventory } = await import('./enumerate');

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-backup-inventory-'));
});

afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('config-backup enumerate live items', () => {
  it('lists sorted valid and invalid items and exposes only portable categories', async () => {
    const skills = path.join(userData, 'skills', 'skills');
    fs.mkdirSync(path.join(skills, 'alpha'), { recursive: true });
    fs.writeFileSync(path.join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: first skill\n---\n');
    fs.mkdirSync(path.join(skills, 'beta'));
    fs.writeFileSync(path.join(userData, 'mcp-servers.json'), JSON.stringify({
      playwright: { type: 'http', url: 'https://x' },
      fs: { type: 'stdio', command: 'node' },
      broken: { type: 'secret-value' },
    }));
    fs.writeFileSync(path.join(userData, 'unrelated.json'), '[]');
    expect(await enumerateLiveInventory()).toEqual({
      items: [
        { id: 'skill:alpha', kind: 'skill', name: 'alpha', detail: 'first skill', valid: true },
        { id: 'skill:beta', kind: 'skill', name: 'beta', valid: false, invalidReason: 'SKILL.md is required' },
        { id: 'mcp:broken', kind: 'mcp', name: 'broken', valid: false, invalidReason: 'Server type must be stdio or http' },
        { id: 'mcp:fs', kind: 'mcp', name: 'fs', detail: 'stdio', valid: true },
        { id: 'mcp:playwright', kind: 'mcp', name: 'playwright', detail: 'http', valid: true },
      ],
      issues: [],
    });
  });

  it('keeps Skills available when the MCP inventory is unreadable', async () => {
    const directory = path.join(userData, 'skills', 'skills', 'alpha');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), '---\nname: alpha\n---\n');
    fs.writeFileSync(path.join(userData, 'mcp-servers.json'), '{secret malformed');
    expect(await enumerateLiveInventory()).toMatchObject({
      items: [{ id: 'skill:alpha', valid: true }],
      issues: [{ scope: 'mcp', message: 'Could not read local mcp-servers.json as a keyed JSON object.' }],
    });
  });
});
