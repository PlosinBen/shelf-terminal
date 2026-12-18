import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NOTES_OP } from '@shared/markdown-note';
import { SKILL_READ_BATCH_MAX_BYTES, SKILL_READ_BATCH_MAX_ITEMS, SKILL_READ_OP } from '@shared/skill-files';
import { createRootNotesService } from '../records/root-notes-service';
import { CONSULTATION_OP } from '@shared/agent-consultation';
import { createConsultationManager } from './consultation';
import { WORKTREE_MERGE as M } from '@shared/worktree-merge';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Project } from '@shared/projects';
import { CODEX_PROVIDER, FAKE_PROVIDER } from '@shared/agent-providers';
import { SHELF_MCP } from '@shared/shelf-mcp';
import { randomUUID } from 'node:crypto';

const listSkills = vi.fn();
const getSkill = vi.fn();
const importSkillFiles = vi.fn();
const updateSkill = vi.fn();
const isSkillLocked = vi.fn();
const listSkillAuxFiles = vi.fn();
const readSkillFile = vi.fn();
const writeSkillFile = vi.fn();
const deleteSkillFile = vi.fn();
const resolveAuxPath = vi.fn();
vi.mock('../skills-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('../skills-store')>(),
  listSkills: (...a: unknown[]) => listSkills(...a),
  getSkill: (...a: unknown[]) => getSkill(...a),
  importSkillFiles: (...a: unknown[]) => importSkillFiles(...a),
  updateSkill: (...a: unknown[]) => updateSkill(...a),
  isSkillLocked: (...a: unknown[]) => isSkillLocked(...a),
  listSkillAuxFiles: (...a: unknown[]) => listSkillAuxFiles(...a),
  readSkillFile: (...a: unknown[]) => readSkillFile(...a),
  writeSkillFile: (...a: unknown[]) => writeSkillFile(...a),
  deleteSkillFile: (...a: unknown[]) => deleteSkillFile(...a),
  resolveAuxPath: (...a: unknown[]) => resolveAuxPath(...a),
}));
const onSkillsChanged = vi.fn();
vi.mock('../skills-sync', () => ({ onSkillsChanged: () => onSkillsChanged() }));

const requestWebPermission = vi.fn();
const requestBrowserOpen = vi.fn();
const openWebTab = vi.fn();
const webFetch = vi.fn();
const isGranted = vi.fn();
const grant = vi.fn();
vi.mock('../web-permission', () => ({
  requestWebPermission: (...a: unknown[]) => requestWebPermission(...a),
}));
vi.mock('../browser-open', () => ({
  requestBrowserOpen: (...a: unknown[]) => requestBrowserOpen(...a),
  openWebTab: (...a: unknown[]) => openWebTab(...a),
}));
vi.mock('../web-session', () => ({
  webFetch: (...a: unknown[]) => webFetch(...a),
}));
vi.mock('../web-grants', () => ({
  isGranted: (...a: unknown[]) => isGranted(...a),
  grant: (...a: unknown[]) => grant(...a),
}));

const getRootNotesForTest = vi.fn();
vi.mock('../records/root-notes', () => ({ getRootNotes: () => getRootNotesForTest() }));
const getProjects = vi.fn();
const getMainWindow = vi.fn();
vi.mock('../app-state', () => ({
  getMainWindow: () => getMainWindow(),
}));
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({
    get: (projectId: string) => (getProjects() as Project[])
      .find((project) => project.id === projectId) ?? null,
  }),
}));

const mergeWorktreeProject = vi.fn();
vi.mock('../worktree/merge-service', () => ({ mergeWorktreeProject: (...args: unknown[]) => mergeWorktreeProject(...args) }));
const isAutopilotWorker = vi.fn();
vi.mock('./delegation-runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('./delegation-runtime')>(),
  requireDelegationRuntime: () => ({ service: { isAutopilotWorker } }),
}));
const createConnector = vi.fn();
vi.mock('../connector', () => ({ createConnector: (...args: unknown[]) => createConnector(...args) }));
vi.mock('../worktree/feature-notes', () => ({
}));

import {
  configureConsultationTools,
  handleAppTool,
  isSafeAppToolOp,
  isKnownAppToolOp,
  NESTED_WORKTREE_CREATE_ERROR,
} from './app-tool';

beforeEach(() => {
  listSkills.mockReset();
  getSkill.mockReset();
  importSkillFiles.mockReset();
  updateSkill.mockReset();
  isSkillLocked.mockReset();
  listSkillAuxFiles.mockReset();
  readSkillFile.mockReset();
  writeSkillFile.mockReset();
  deleteSkillFile.mockReset();
  resolveAuxPath.mockReset();
  onSkillsChanged.mockReset();
  getProjects.mockReset();
  getMainWindow.mockReset();
  requestWebPermission.mockReset();
  requestBrowserOpen.mockReset();
  openWebTab.mockReset();
  webFetch.mockReset();
  isGranted.mockReset();
  grant.mockReset();
  createConnector.mockReset();
  mergeWorktreeProject.mockReset();
  isAutopilotWorker.mockReset();
});

describe('internal Shelf MCP bootstrap', () => {
  it('uses only the transport Project and Agent session, returning no private key', async () => {
    getProjects.mockReturnValue([{ id: 'p' }]);
    const endpointId = randomUUID();
    const result = await handleAppTool(SHELF_MCP.AUTHORIZE, { endpointId }, { projectId: 'p', agentSessionId: 'a' });
    expect(result).toMatchObject({ ok: true, data: { projectId: 'p', agentSessionId: 'a', endpointId, publicKey: expect.any(String), token: expect.any(String) } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('rejects missing/unknown Project and missing Agent context', async () => {
    getProjects.mockReturnValue([{ id: 'p' }]);
    for (const context of [{}, { projectId: 'unknown', agentSessionId: 'a' }, { projectId: 'p' }]) {
      expect((await handleAppTool(SHELF_MCP.AUTHORIZE, { endpointId: randomUUID() }, context)).ok).toBe(false);
    }
  });

  it('rejects caller-supplied scope and malformed endpoint identities', async () => {
    getProjects.mockReturnValue([{ id: 'p' }]);
    for (const args of [{ endpointId: randomUUID(), projectId: 'other' }, { endpointId: randomUUID(), agentSessionId: 'other' }, { endpointId: 'bad' }]) {
      expect((await handleAppTool(SHELF_MCP.AUTHORIZE, args, { projectId: 'p', agentSessionId: 'a' })).ok).toBe(false);
    }
  });
});

describe('app-tool dispatcher (browser prompt ownership)', () => {
  it('passes the source project to the web.fetch permission prompt', async () => {
    isGranted.mockReturnValue(false);
    requestWebPermission.mockResolvedValue('once');
    webFetch.mockResolvedValue({ status: 200, headers: {}, body: 'ok' });

    const result = await handleAppTool(
      'web.fetch',
      { url: 'https://kibana.corp.com/api/status' },
      { projectId: 'project-b' },
    );

    expect(result.ok).toBe(true);
    expect(requestWebPermission).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-b' }), undefined, undefined);
  });

  it('passes the source project to browser_open and opens the tab there', async () => {
    requestBrowserOpen.mockResolvedValue('open');

    const result = await handleAppTool(
      'web.open',
      { url: 'https://kibana.corp.com/login' },
      { projectId: 'project-b' },
    );

    expect(result.ok).toBe(true);
    expect(requestBrowserOpen).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-b' }), undefined, undefined);
    expect(openWebTab).toHaveBeenCalledWith('project-b', 'https://kibana.corp.com/login');
  });

  it.each(['web.fetch', 'web.open'])('%s fails loudly without a project context', async (op) => {
    const result = await handleAppTool(op, { url: 'https://kibana.corp.com/login' });

    expect(result).toEqual({ ok: false, error: `${op} requires a project context` });
  });
});

/**
 * Promise rationale: worktree proposal tools are an agent-facing human gate,
 * so invalid project kinds must fail before note resolution or renderer IPC.
 * These assertions protect the boundary, not registry implementation details;
 * behavior changes must review the model-facing tool descriptions and the
 * durable app-tool bridge contract together.
 */
describe('app-tool dispatcher (worktree proposals)', () => {
  const send = vi.fn();

  beforeEach(() => {
    getMainWindow.mockReturnValue({ isDestroyed: () => false, webContents: { send } });
    const connector = { exec: vi.fn() };
    createConnector.mockReturnValue(connector);
    getProjects.mockReturnValue([
      {
        id: 'base', name: 'Base', cwd: '/repo', connection: { type: 'local' },
        featureNoteDir: '.agent/features',
      },
      {
        id: 'child', name: 'Feature', cwd: '/repo-feature', connection: { type: 'local' },
        parentProjectId: 'base', featureNoteDir: '.agent/features',
      },
    ]);
    send.mockReset();
  });

  it('propose_create opens a prefilled dialog without a git side effect', async () => {
    const r = await handleAppTool('worktree.propose_create', { branch: 'feature/worktree' }, { projectId: 'base' });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({
      opened: true,
      branch: 'feature/worktree',
    });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', branch: 'feature/worktree',
    });
  });

  it('prefills a provider key and echoes it in the acknowledgement', async () => {
    const result = await handleAppTool('worktree.propose_create', { agent: CODEX_PROVIDER }, { projectId: 'base' });
    expect(result).toMatchObject({ ok: true, data: { agent: CODEX_PROVIDER } });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', agent: CODEX_PROVIDER,
    });
  });

  it('passes the trusted caller View to Create instead of a model-supplied source', async () => {
    getProjects.mockReturnValue([{ id: 'base', name: 'Base', cwd: '/repo', connection: { type: 'local' },
      agentViews: { caller: { provider: CODEX_PROVIDER, prefs: { nativeApproval: 'never' } } } }]);
    const result = await handleAppTool('worktree.propose_create', { agent: CODEX_PROVIDER, sourceAgentSessionId: 'spoofed' },
      { projectId: 'base', agentViewId: 'caller' });
    expect(result.ok).toBe(true);
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', agent: CODEX_PROVIDER, sourceAgentSessionId: 'caller',
    });
  });

  it('passes Work and reference Note revision snapshots to the Create proposal', async () => {
    getProjects.mockReturnValue([{ id: 'base', name: 'Base', cwd: '/repo', connection: { type: 'local' },
      agentViews: { caller: { provider: CODEX_PROVIDER } } }]);
    const workNote = { id: 'work', revision: 4 };
    const referenceNotes = [{ id: 'reference', revision: 2 }];
    const result = await handleAppTool('worktree.propose_create', { workNote, referenceNotes },
      { projectId: 'base', agentViewId: 'caller' });
    expect(result).toMatchObject({ ok: true, data: { workNote, referenceNotes } });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', sourceAgentSessionId: 'caller', workNote, referenceNotes,
    });
  });

  it.each(['unknown', '', null, 42, FAKE_PROVIDER])('rejects invalid or hidden agent %j without opening UI', async (agent) => {
    vi.stubEnv('DEV', false);
    try {
      const result = await handleAppTool('worktree.propose_create', { agent }, { projectId: 'base' });
      expect(result).toMatchObject({ ok: false, error: expect.any(String) });
      expect(send).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it('propose_create rejects a nested worktree before resolving notes or sending IPC', async () => {
    const r = await handleAppTool(
      'worktree.propose_create',
      { branch: 'feature/nested', note: '.agent/features/a.md' },
      { projectId: 'child' },
    );

    expect(r).toEqual({
      ok: false,
      error: NESTED_WORKTREE_CREATE_ERROR,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('propose_create fails loudly for an unknown project without sending IPC', async () => {
    const r = await handleAppTool(
      'worktree.propose_create',
      {},
      { projectId: 'missing' },
    );

    expect(r).toEqual({ ok: false, error: 'project not found: missing' });
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts an empty legacy selection without binding work', async () => {
    const result = await handleAppTool('worktree.propose_create', { notes: [] }, { projectId: 'base' });
    expect(result).toMatchObject({ ok: true, data: { opened: true } });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', { projectId: 'base' });
  });

  it.each(['worktree.propose_create', 'autopilot.create', 'autopilot.attach', 'agent_delegation.send'])(
    'rejects a retired file selection before opening or dispatching from %s', async operation => {
      const result = await handleAppTool(operation, { notes: ['legacy.md'] }, { projectId: 'base' });
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Select a Work Note') });
      expect(send).not.toHaveBeenCalled();
    });

  it('propose_finish opens the gate for a worktree', async () => {
    const r = await handleAppTool('worktree.propose_finish', {}, { projectId: 'child' });
    expect(r.ok).toBe(true);
    expect(send).toHaveBeenCalledWith('worktree:propose-finish', { projectId: 'child' });
  });

  it('propose_finish fails loudly outside a worktree and sends no IPC', async () => {
    const r = await handleAppTool('worktree.propose_finish', {}, { projectId: 'base' });
    expect(r).toEqual({ ok: false, error: 'Base is not a worktree — nothing to finish' });
    expect(send).not.toHaveBeenCalled();
  });

  it('explains merge-only confirmation for a long-term child', async () => {
    getProjects.mockReturnValue([{ id: 'child', parentProjectId: 'base', longTermWorktree: true }]);
    const result = await handleAppTool('worktree.propose_finish', {}, { projectId: 'child' });
    expect(result).toMatchObject({ ok: true, data: { opened: true, message: expect.stringContaining('Only merge') } });
    expect(send).toHaveBeenCalledWith('worktree:propose-finish', { projectId: 'child' });
  });

  it('explains how to remove a missing long-term child without opening Finish', async () => {
    getProjects.mockReturnValue([{ id: 'child', parentProjectId: 'base', longTermWorktree: true, worktreeState: { availability: 'missing' } }]);
    const result = await handleAppTool('worktree.propose_finish', {}, { projectId: 'child' });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Turn off Long-term worktree') });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('app-tool dispatcher (read ops)', () => {
  it('app_skill.list → { skills } from skills-store', async () => {
    listSkills.mockResolvedValue([{ name: 'a' }, { name: 'b', description: 'B' }]);
    const r = await handleAppTool('app_skill.list');
    expect(r).toEqual({ ok: true, data: { skills: [{ name: 'a' }, { name: 'b', description: 'B' }] } });
  });

  it('app_skill.get → { name, content, files } (aux files surfaced)', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nbody');
    listSkillAuxFiles.mockResolvedValue(['scripts/build.sh']);
    const r = await handleAppTool('app_skill.get', { name: 'foo' });
    expect(r).toEqual({ ok: true, data: { name: 'foo', content: '---\nname: foo\n---\nbody', files: ['scripts/build.sh'] } });
    expect(getSkill).toHaveBeenCalledWith('foo');
  });

  it('app_skill.get without a name → ok:false (no throw)', async () => {
    const r = await handleAppTool('app_skill.get', {});
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/name/);
    expect(getSkill).not.toHaveBeenCalled();
  });

  it('app_skill.get for a missing skill → ok:false', async () => {
    getSkill.mockResolvedValue(null);
    const r = await handleAppTool('app_skill.get', { name: 'nope' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
  });

  it('unknown op → ok:false, never throws', async () => {
    const r = await handleAppTool('app_skill.frobnicate', {});
    expect(r).toEqual({ ok: false, error: 'unknown app_tool op: app_skill.frobnicate' });
  });

  it('a throwing handler is caught into ok:false (never throws to caller)', async () => {
    listSkills.mockRejectedValue(new Error('disk gone'));
    const r = await handleAppTool('app_skill.list');
    expect(r).toEqual({ ok: false, error: 'disk gone' });
  });

  it('registry flags: reads are safe, writes are not; delete is not exposed', () => {
    expect(isSafeAppToolOp('app_skill.list')).toBe(true);
    expect(isSafeAppToolOp('app_skill.get')).toBe(true);
    expect(isSafeAppToolOp('app_skill.read_file')).toBe(true);
    expect(isSafeAppToolOp('app_skill.create')).toBe(false); // mutation → confirm
    expect(isSafeAppToolOp('app_skill.update')).toBe(false);
    expect(isSafeAppToolOp('app_skill.write_file')).toBe(false);
    expect(isSafeAppToolOp('app_skill.delete_file')).toBe(false);
    expect(isKnownAppToolOp('app_skill.create')).toBe(true);
    expect(isKnownAppToolOp('app_skill.delete')).toBe(false); // whole-skill delete: never exposed to the agent
  });
});

describe('app-tool dispatcher (batch Skill reads)', () => {
  it.each([
    { op: SKILL_READ_OP.GET, plural: 'names', single: 'name', base: {} },
    { op: SKILL_READ_OP.READ_FILE, plural: 'paths', single: 'path', base: { name: 'foo' } },
  ])('$op rejects invalid batch shapes without reading files', async ({ op, plural, single, base }) => {
    for (const items of [[], Array(SKILL_READ_BATCH_MAX_ITEMS + 1).fill('a'), 'a', [42]]) {
      expect(await handleAppTool(op, { ...base, [plural]: items })).toMatchObject({ ok: false, error: expect.stringContaining(plural) });
    }
    expect(await handleAppTool(op, { ...base, [single]: '', [plural]: ['a'] }))
      .toMatchObject({ ok: false, error: expect.stringContaining('exactly one') });
    expect(await handleAppTool(op, base)).toMatchObject({ ok: false, error: expect.stringContaining(single) });
    expect(getSkill).not.toHaveBeenCalled();
  });

  it('keeps order and duplicates while isolating missing or invalid skill names', async () => {
    getSkill.mockImplementation(async name => name === 'foo' ? 'body' : null);
    listSkillAuxFiles.mockResolvedValue(['reference.md']);
    const success = { ok: true, name: 'foo', content: 'body', files: ['reference.md'] };
    expect(await handleAppTool(SKILL_READ_OP.GET, { names: [' foo ', '*', '', 'foo'] }))
      .toEqual({ ok: true, data: { results: [
        { index: 0, ...success },
        { index: 1, ok: false, error: 'skill not found: *' },
        { index: 2, ok: false, error: 'app_skill.get requires a "name"' },
        { index: 3, ...success },
      ] } });
    expect(await handleAppTool(SKILL_READ_OP.GET, { names: Array(SKILL_READ_BATCH_MAX_ITEMS).fill('foo') }))
      .toEqual({ ok: true, data: { results: Array.from({ length: SKILL_READ_BATCH_MAX_ITEMS }, (_, index) => ({ index, ...success })) } });
  });

  it('enforces the exact UTF-8 JSON limit, including quotes, multibyte text and aux paths', async () => {
    const files = ['參考.md'];
    listSkillAuxFiles.mockResolvedValue(files);
    const prefix = '漢\"\n';
    const reply = { results: [{ index: 0, ok: true, name: 'foo', content: prefix, files }] };
    const content = prefix + 'x'.repeat(SKILL_READ_BATCH_MAX_BYTES - Buffer.byteLength(JSON.stringify(reply)));
    getSkill.mockResolvedValue(content);
    const exact = await handleAppTool(SKILL_READ_OP.GET, { names: ['foo'] });
    expect(exact).toMatchObject({ ok: true, data: { results: [{ ok: true, content }] } });
    expect(Buffer.byteLength(JSON.stringify(exact.data))).toBe(SKILL_READ_BATCH_MAX_BYTES);

    getSkill.mockResolvedValue(content + 'x');
    expect(await handleAppTool(SKILL_READ_OP.GET, { names: ['foo'] }))
      .toMatchObject({ ok: true, data: { results: [{ index: 0, ok: false, error: expect.stringContaining('Split the batch') }] } });
    expect(await handleAppTool(SKILL_READ_OP.GET, { name: 'foo' }))
      .toEqual({ ok: true, data: { name: 'foo', content: content + 'x', files } });
  });

  it('omits oversized files and error details while retaining later successes and every index', async () => {
    getSkill.mockResolvedValue('skill');
    const hugePath = '"'.repeat(SKILL_READ_BATCH_MAX_BYTES);
    const mainContent = '漢'.repeat(60_000);
    const content = new Map([['first', mainContent], ['second', mainContent], ['small', 'small']]);
    resolveAuxPath.mockImplementation((_name, filePath) => filePath === hugePath ? null : '/valid');
    readSkillFile.mockImplementation(async (_name, filePath) => content.get(filePath) ?? null);
    const paths = ['first', 'second', hugePath, 'missing', 'small'];
    const result = await handleAppTool(SKILL_READ_OP.READ_FILE, { name: 'foo', paths });
    expect(result).toEqual({ ok: true, data: { results: [
      { index: 0, ok: true, name: 'foo', path: 'first', content: mainContent },
      { index: 1, ok: false, error: expect.stringContaining('Split the batch') },
      { index: 2, ok: false, error: 'invalid or reserved skill file path' },
      { index: 3, ok: false, error: 'file not found: missing' },
      { index: 4, ok: true, name: 'foo', path: 'small', content: 'small' },
    ] } });
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThanOrEqual(SKILL_READ_BATCH_MAX_BYTES);
    expect(getSkill).toHaveBeenCalledExactlyOnceWith('foo');
    expect(readSkillFile).not.toHaveBeenCalledWith('foo', hugePath);
  });
});

describe('app-tool dispatcher (aux-file ops)', () => {
  it('read_file → { name, path, content }', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb'); // skill exists
    resolveAuxPath.mockReturnValue('/abs/foo/scripts/build.sh'); // valid path
    readSkillFile.mockResolvedValue('#!/bin/sh');
    const r = await handleAppTool('app_skill.read_file', { name: 'foo', path: 'scripts/build.sh' });
    expect(r).toEqual({ ok: true, data: { name: 'foo', path: 'scripts/build.sh', content: '#!/bin/sh' } });
  });

  it('read_file on a missing skill → ok:false (never reads)', async () => {
    getSkill.mockResolvedValue(null);
    const r = await handleAppTool('app_skill.read_file', { name: 'ghost', path: 'a.txt' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
    expect(readSkillFile).not.toHaveBeenCalled();
  });

  it('read_file on a reserved/invalid path → ok:false distinct from a missing file', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    resolveAuxPath.mockReturnValue(null); // guard rejects (e.g. SKILL.md / ..)
    const r = await handleAppTool('app_skill.read_file', { name: 'foo', path: 'SKILL.md' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/invalid or reserved/);
    expect(readSkillFile).not.toHaveBeenCalled();
  });

  it('read_file on an absent file → ok:false (file not found)', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    resolveAuxPath.mockReturnValue('/abs/foo/nope.txt');
    readSkillFile.mockResolvedValue(null);
    const r = await handleAppTool('app_skill.read_file', { name: 'foo', path: 'nope.txt' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/file not found/);
  });

  it('write_file writes + fires onSkillsChanged, returns { name, path }', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb'); // exists
    isSkillLocked.mockReturnValue(false);
    writeSkillFile.mockResolvedValue({ ok: true });
    const r = await handleAppTool('app_skill.write_file', { name: 'foo', path: 'scripts/build.sh', content: 'echo hi' });
    expect(r).toEqual({ ok: true, data: { name: 'foo', path: 'scripts/build.sh' } });
    expect(writeSkillFile).toHaveBeenCalledWith('foo', 'scripts/build.sh', 'echo hi', expect.any(Function));
    expect(onSkillsChanged).toHaveBeenCalledTimes(1);
  });

  it('write_file allows empty content (an empty aux file is valid)', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    isSkillLocked.mockReturnValue(false);
    writeSkillFile.mockResolvedValue({ ok: true });
    const r = await handleAppTool('app_skill.write_file', { name: 'foo', path: 'empty.txt', content: '' });
    expect(r.ok).toBe(true);
    expect(writeSkillFile).toHaveBeenCalledWith('foo', 'empty.txt', '', expect.any(Function));
  });

  it('write_file with non-string content → ok:false, touches nothing', async () => {
    const r = await handleAppTool('app_skill.write_file', { name: 'foo', path: 'a.txt' });
    expect(r.ok).toBe(false);
    expect(getSkill).not.toHaveBeenCalled();
    expect(writeSkillFile).not.toHaveBeenCalled();
  });

  it('write_file on a missing skill → ok:false (aux files cannot bootstrap a skill)', async () => {
    getSkill.mockResolvedValue(null);
    const r = await handleAppTool('app_skill.write_file', { name: 'ghost', path: 'a.txt', content: 'x' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
    expect(writeSkillFile).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('write_file on a locked skill → ok:false, never writes (holds in bypass mode)', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    isSkillLocked.mockReturnValue(true);
    const r = await handleAppTool('app_skill.write_file', { name: 'foo', path: 'a.txt', content: 'x' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/locked/);
    expect(writeSkillFile).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('write_file surfaces a store error (e.g. path guard) without firing onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    isSkillLocked.mockReturnValue(false);
    writeSkillFile.mockResolvedValue({ ok: false, error: 'Invalid or reserved skill file path: ../x' });
    const r = await handleAppTool('app_skill.write_file', { name: 'foo', path: '../x', content: 'x' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Invalid or reserved/);
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('delete_file deletes + fires onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    isSkillLocked.mockReturnValue(false);
    deleteSkillFile.mockResolvedValue({ ok: true });
    const r = await handleAppTool('app_skill.delete_file', { name: 'foo', path: 'a.txt' });
    expect(r).toEqual({ ok: true, data: { name: 'foo', path: 'a.txt' } });
    expect(deleteSkillFile).toHaveBeenCalledWith('foo', 'a.txt', expect.any(Function));
    expect(onSkillsChanged).toHaveBeenCalledTimes(1);
  });

  it('delete_file on a locked skill → ok:false, never deletes', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    isSkillLocked.mockReturnValue(true);
    const r = await handleAppTool('app_skill.delete_file', { name: 'foo', path: 'a.txt' });
    expect(r.ok).toBe(false);
    expect(deleteSkillFile).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('delete_file surfaces a store error (absent file) without firing onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: foo\n---\nb');
    isSkillLocked.mockReturnValue(false);
    deleteSkillFile.mockResolvedValue({ ok: false, error: 'file not found: a.txt' });
    const r = await handleAppTool('app_skill.delete_file', { name: 'foo', path: 'a.txt' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/file not found/);
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });
});

describe('app-tool dispatcher (write ops)', () => {
  it('app_skill.create writes verbatim and returns the final name', async () => {
    const content = '---\nname: deploy-helper\ndescription: Deployment helper\n---\nbody';
    const r = await handleAppTool('app_skill.create', { content });
    expect(r).toEqual({ ok: true, data: { name: 'deploy-helper' } });
    expect(importSkillFiles).toHaveBeenCalledWith('deploy-helper', new Map([
      ['SKILL.md', { contents: Buffer.from(content), executable: false }],
    ]), []);
    expect(onSkillsChanged).toHaveBeenCalledTimes(1);
  });

  it('app_skill.create surfaces a name collision without broadcasting', async () => {
    importSkillFiles.mockRejectedValue(new Error('A skill named "x" already exists'));
    const r = await handleAppTool('app_skill.create', { content: '---\nname: x\ndescription: Fixture\n---\nb' });
    expect(r).toEqual({ ok: false, error: 'A skill named "x" already exists' });
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it.each([
    ['---\nname: new-name\n---\nBody', 'SKILL.md frontmatter description must be a non-empty string.'],
    ['---\n"name": new-name # comment\ndescription: Fixture\n---\nBody',
      'Shelf could not read back the YAML name. Declare it on a standalone line, for example: name: demo. Use LF line endings.'],
  ])('rejects invalid content in both operations before writing or broadcasting', async (content, error) => {
    getSkill.mockResolvedValue('existing content');
    expect(await handleAppTool('app_skill.create', { content })).toEqual({ ok: false, error });
    expect(await handleAppTool('app_skill.update', { name: 'old', content })).toEqual({ ok: false, error });
    expect(importSkillFiles).not.toHaveBeenCalled();
    expect(updateSkill).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.create without content → ok:false, touches nothing', async () => {
    const r = await handleAppTool('app_skill.create', {});
    expect(r.ok).toBe(false);
    expect(importSkillFiles).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.update writes by name, returns finalName, fires onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: old\n---\nb'); // exists → passes the guard
    updateSkill.mockResolvedValue({ ok: true, name: 'renamed' });
    const content = '---\nname: "renamed"\ndescription: Fixture\n---\nb';
    const r = await handleAppTool('app_skill.update', { name: 'old', content });
    expect(r).toEqual({ ok: true, data: { name: 'renamed' } });
    expect(updateSkill).toHaveBeenCalledWith('old', content, expect.any(Function));
    expect(onSkillsChanged).toHaveBeenCalledTimes(1);
  });

  it('app_skill.update on a non-existent skill → ok:false, never upserts (no create)', async () => {
    getSkill.mockResolvedValue(null); // skill does not exist
    const r = await handleAppTool('app_skill.update', { name: 'does-not-exist', content: '---\nname: does-not-exist\ndescription: Fixture\n---\nb' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
    expect(updateSkill).not.toHaveBeenCalled(); // must not fall through to the store's upsert
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.update on a locked skill → ok:false, never writes (holds in bypass mode)', async () => {
    getSkill.mockResolvedValue('---\nname: locked-one\ndescription: Fixture\n---\nb'); // exists
    isSkillLocked.mockReturnValue(true);
    const r = await handleAppTool('app_skill.update', { name: 'locked-one', content: '---\nname: locked-one\ndescription: Fixture\n---\nnew' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/locked/);
    expect(updateSkill).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.update surfaces store errors without firing onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: old\n---\nb'); // exists → passes the guard
    updateSkill.mockResolvedValue({ ok: false, error: 'needs a name' });
    const r = await handleAppTool('app_skill.update', { name: 'old', content: '---\nname: old\ndescription: Fixture\n---\nbody' });
    expect(r).toEqual({ ok: false, error: 'needs a name' });
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });
});

it('rechecks agent edit permission at the serialized write boundary', async () => {
  getSkill.mockResolvedValue('---\nname: foo\n---\nbody');
  isSkillLocked.mockReturnValue(false);
  updateSkill.mockImplementationOnce(async (_name: string, _content: string, beforeMutation: () => Promise<void>) => {
    // A UI lock was queued before this source write got its turn.
    isSkillLocked.mockReturnValue(true);
    await beforeMutation();
    return { ok: true, name: 'foo' };
  });
  const result = await handleAppTool('app_skill.update', { name: 'foo', content: '---\nname: foo\ndescription: Fixture\n---\nchanged' });
  expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/locked against agent edits/) });
  expect(onSkillsChanged).not.toHaveBeenCalled();
});

describe('direct worktree merge tool', () => {
  it('rejects an Autopilot worker before invoking Git even if it supplies a different View identity', async () => {
    isAutopilotWorker.mockReturnValue(true);
    const result = await handleAppTool(M.OP, { targetBranch: 'main', agentViewId: 'other' }, {
      projectId: 'child', agentViewId: 'worker',
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Merge using the Shelf UI') });
    expect(isAutopilotWorker).toHaveBeenCalledWith({ projectId: 'child', agentViewId: 'worker' });
    expect(mergeWorktreeProject).not.toHaveBeenCalled();
  });
  it('awaits the result and uses caller context rather than supplied paths or project ids', async () => {
    let resolve!: (value: unknown) => void;
    mergeWorktreeProject.mockImplementation(() => new Promise(r => { resolve = r; }));
    const pending = handleAppTool(M.OP, { targetBranch: 'main', projectId: 'forged', cwd: '/forged' }, { projectId: 'child' });
    expect(mergeWorktreeProject).toHaveBeenCalledWith('child', 'main', undefined);
    const result = { outcome: M.OUTCOME.MERGED, sourceCommit: 'abc', targetBranch: 'main' };
    resolve(result);
    expect(await pending).toEqual({ ok: true, data: result });
    expect(getMainWindow).not.toHaveBeenCalled();
  });
  it('returns a structured failure without misreporting it as a successful tool', async () => {
    const result = { outcome: M.OUTCOME.NON_FF, targetBranch: 'main', error: 'Git rejected non-fast-forward' };
    mergeWorktreeProject.mockResolvedValue(result);
    expect(await handleAppTool(M.OP, { targetBranch: 'main' }, { projectId: 'child' }))
      .toEqual({ ok: false, error: result.error, data: result });
  });

  it('is registered as a mutation rather than a read-only proposal', () => {
    expect(isKnownAppToolOp(M.OP)).toBe(true);
    expect(isSafeAppToolOp(M.OP)).toBe(false);
  });
});

describe('consultation app tools', () => {
  it('routes the five operations with trusted context and restricts the consultant bridge', async () => {
    const owner = { tabId: 'tab-a', sessionId: 'view-a', projectId: 'project-a', provider: CODEX_PROVIDER } as const;
    const caller = { agentTabId: owner.tabId, agentViewId: owner.sessionId, projectId: owner.projectId, provider: owner.provider };
    let resolve!: () => void;
    const promise = new Promise<void>(accept => { resolve = accept; });
    const manager = createConsultationManager({
      owner: ctx => ctx.agentTabId === owner.tabId && ctx.agentViewId === owner.sessionId
        && ctx.projectId === owner.projectId && ctx.provider === owner.provider ? owner : undefined,
      providers: () => [FAKE_PROVIDER], profiles: () => undefined,
      create: () => ({
        initialize: async () => ({ currentModel: 'fake-model' }),
        async *query() {
          await promise;
          yield { type: 'status', payload: { state: 'idle' } };
        },
        stop: async () => resolve(), dispose: resolve,
      }),
      update: vi.fn(), raw: vi.fn(), fold: vi.fn(), wake: vi.fn(), report: vi.fn(),
      canDeliver: () => false, deliveryChanged: vi.fn(),
    });
    configureConsultationTools(manager);
    expect(await handleAppTool(CONSULTATION_OP.LIST, caller)).toMatchObject({ ok: false });
    expect(await handleAppTool(CONSULTATION_OP.LIST, { projectId: 'forged', provider: 'forged' }, caller)).toMatchObject({
      ok: true, data: { callerProvider: CODEX_PROVIDER, providers: [{ provider: FAKE_PROVIDER }] },
    });
    const started = await handleAppTool(CONSULTATION_OP.CONSULT, { provider: FAKE_PROVIDER, prompt: 'Review the diff' }, caller);
    expect(started).toMatchObject({ ok: true, data: { consultationId: expect.any(String), state: 'starting' } });
    const { consultationId } = started.data as { consultationId: string };
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-consultant-notes-'));
    const identities = [{ id: owner.projectId, parentProjectId: null }, { id: 'child', parentProjectId: owner.projectId },
      { id: 'another-root', parentProjectId: null }];
    getProjects.mockReturnValue(identities);
    const notes = createRootNotesService(home, () => identities);
    getRootNotesForTest.mockReturnValue(notes);
    const args = { consultationId, content: 'Review' };
    const consultant = { consultationId, agentSessionId: 'transport-session', projectId: owner.projectId, provider: FAKE_PROVIDER } as const;
    expect(await handleAppTool(CONSULTATION_OP.GET, {}, caller)).toMatchObject({ ok: true, data: { consultationId, confirmedModel: 'fake-model' } });
    try {
      const endpoint = { endpointId: randomUUID() };
      expect(await handleAppTool(SHELF_MCP.AUTHORIZE, endpoint, consultant)).toMatchObject({
        ok: true, data: { projectId: owner.projectId, agentSessionId: consultant.agentSessionId },
      });
      expect(await handleAppTool(SHELF_MCP.AUTHORIZE, endpoint, { ...consultant, provider: CODEX_PROVIDER })).toMatchObject({ ok: false });
      const own = await notes.createUser('child', { title: 'Shared', body: 'Child content' });
      const other = await notes.createUser('another-root', { title: 'Other', body: 'Private Child content' });
      expect(await handleAppTool(NOTES_OP.LIST, {}, consultant)).toMatchObject({ ok: true, data: { notes: [{ id: own.id }] } });
      expect(await handleAppTool(NOTES_OP.GET, { id: own.id }, consultant)).toMatchObject({ ok: true, data: { body: own.body } });
      expect(await handleAppTool(NOTES_OP.GET, { id: other.id }, consultant)).toMatchObject({ ok: false });
      const query = { category: ['note', 'feedback'], textContains: 'CHILD CONTENT', isDone: false };
      const { body: _body, ...summary } = own;
      expect(await handleAppTool(NOTES_OP.LIST, query, consultant)).toEqual({
        ok: true, data: { notes: [{ ...summary, matches: { titleMatched: false, body: [{ line: 1, text: own.body }] } }] },
      });
      expect(await handleAppTool(NOTES_OP.LIST, { ...query, projectId: 'another-root' }, consultant)).toMatchObject({ ok: false });
      expect(await handleAppTool(NOTES_OP.LIST, query, { ...consultant, isActive: () => false })).toMatchObject({ ok: false });
      expect(await handleAppTool(NOTES_OP.GET, { id: other.id, projectId: 'another-root' }, consultant)).toMatchObject({ ok: false });
      expect(await handleAppTool(NOTES_OP.GET, { id: other.id }, { ...consultant, projectId: 'another-root' })).toMatchObject({ ok: false });
      expect(await handleAppTool(NOTES_OP.GET, { id: own.id }, { ...consultant, isActive: () => false })).toMatchObject({ ok: false });
      expect(await handleAppTool(NOTES_OP.UPDATE, { id: own.id, expectedRevision: 1, body: 'Mutation' }, consultant)).toMatchObject({ ok: false });
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
    expect(await handleAppTool(CONSULTATION_OP.LIST, {}, consultant)).toMatchObject({ ok: false });
    expect(await handleAppTool('app_skill.list', {}, consultant)).toMatchObject({ ok: false });
    expect(await handleAppTool(CONSULTATION_OP.SUBMIT, args, caller)).toMatchObject({ ok: false });
    expect(await handleAppTool(CONSULTATION_OP.SUBMIT, args, consultant)).toMatchObject({ ok: true, data: { state: 'completed' } });
    expect(await handleAppTool(CONSULTATION_OP.STOP, args, caller)).toMatchObject({ ok: true, data: { status: 'not_running' } });
    manager.dispose();
  });
});
