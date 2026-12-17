import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NOTES_OP } from '@shared/markdown-note';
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
const createSkill = vi.fn();
const updateSkill = vi.fn();
const deleteSkill = vi.fn();
const isSkillLocked = vi.fn();
const listSkillAuxFiles = vi.fn();
const readSkillFile = vi.fn();
const writeSkillFile = vi.fn();
const deleteSkillFile = vi.fn();
const resolveAuxPath = vi.fn();
vi.mock('../skills-store', () => ({
  listSkills: (...a: unknown[]) => listSkills(...a),
  getSkill: (...a: unknown[]) => getSkill(...a),
  createSkill: (...a: unknown[]) => createSkill(...a),
  updateSkill: (...a: unknown[]) => updateSkill(...a),
  deleteSkill: (...a: unknown[]) => deleteSkill(...a),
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
const listFeatureNotes = vi.fn();
vi.mock('../worktree/feature-notes', () => ({
  listFeatureNotes: (...args: unknown[]) => listFeatureNotes(...args),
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
  createSkill.mockReset();
  updateSkill.mockReset();
  deleteSkill.mockReset();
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
  listFeatureNotes.mockReset();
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
    listFeatureNotes.mockResolvedValue({
      ok: true,
      notes: [
        { path: '.agent/features/worktree-flow.md' },
        { path: '.agent/features/a.md' },
        { path: '.agent/features/b.md' },
        { path: '.agent/features/c.md' },
      ],
    });
    send.mockReset();
  });

  it('propose_create opens a prefilled dialog without a git side effect', async () => {
    const r = await handleAppTool('worktree.propose_create', { branch: 'feature/worktree', note: '.agent/features/worktree-flow.md' }, { projectId: 'base' });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({
      opened: true,
      branch: 'feature/worktree',
      notePaths: ['.agent/features/worktree-flow.md'],
    });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', branch: 'feature/worktree', notePaths: ['.agent/features/worktree-flow.md'],
    });
  });

  it('prefills a provider key and echoes it in the acknowledgement', async () => {
    const result = await handleAppTool('worktree.propose_create', { agent: CODEX_PROVIDER }, { projectId: 'base' });
    expect(result).toMatchObject({ ok: true, data: { agent: CODEX_PROVIDER } });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', notePaths: [], agent: CODEX_PROVIDER,
    });
  });

  it('passes the trusted caller View to Create instead of a model-supplied source', async () => {
    getProjects.mockReturnValue([{ id: 'base', name: 'Base', cwd: '/repo', connection: { type: 'local' },
      agentViews: { caller: { provider: CODEX_PROVIDER, prefs: { nativeApproval: 'never' } } } }]);
    const result = await handleAppTool('worktree.propose_create', { agent: CODEX_PROVIDER, sourceAgentSessionId: 'spoofed' },
      { projectId: 'base', agentViewId: 'caller' });
    expect(result.ok).toBe(true);
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', notePaths: [], agent: CODEX_PROVIDER, sourceAgentSessionId: 'caller',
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
      projectId: 'base', sourceAgentSessionId: 'caller', notePaths: [], workNote, referenceNotes,
    });
  });

  it.each(['unknown', '', null, 42, FAKE_PROVIDER])('rejects invalid or hidden agent %j without opening UI', async (agent) => {
    vi.stubEnv('DEV', false);
    try {
      const result = await handleAppTool('worktree.propose_create', { agent, note: 'a.md' }, { projectId: 'base' });
      expect(result).toMatchObject({ ok: false, error: expect.any(String) });
      expect(send).not.toHaveBeenCalled();
      expect(listFeatureNotes).not.toHaveBeenCalled();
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
    expect(listFeatureNotes).not.toHaveBeenCalled();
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

  it('propose_create accepts empty args and sends normalized notePaths', async () => {
    const r = await handleAppTool('worktree.propose_create', { branch: '   ', note: '   ', notes: ['', '  '] }, { projectId: 'base' });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ opened: true, notePaths: [] });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base', notePaths: [],
    });
  });

  it('propose_create merges legacy note and notes into deduped notePaths', async () => {
    const r = await handleAppTool('worktree.propose_create', {
      branch: ' feature/multi ',
      note: ' .agent/features/a.md ',
      notes: [
        '.agent/features/b.md',
        ' .agent/features/a.md ',
        '',
        42,
        '.agent/features/c.md',
      ],
    }, { projectId: 'base' });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({
      opened: true,
      branch: 'feature/multi',
      notePaths: ['.agent/features/a.md', '.agent/features/b.md', '.agent/features/c.md'],
    });
    expect(send).toHaveBeenCalledWith('worktree:propose-create', {
      projectId: 'base',
      branch: 'feature/multi',
      notePaths: ['.agent/features/a.md', '.agent/features/b.md', '.agent/features/c.md'],
    });
  });

  it('propose_create resolves a unique basename to its canonical configured path', async () => {
    const r = await handleAppTool('worktree.propose_create', {
      note: 'worktree-flow.md',
    }, { projectId: 'base' });

    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ notePaths: ['.agent/features/worktree-flow.md'] });
    expect(listFeatureNotes).toHaveBeenCalledWith(
      expect.anything(),
      '/repo',
      '.agent/features',
    );
  });

  it('propose_create dedupes exact and basename identifiers after canonicalization', async () => {
    const r = await handleAppTool('worktree.propose_create', {
      note: '.agent/features/a.md',
      notes: ['a.md'],
    }, { projectId: 'base' });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ notePaths: ['.agent/features/a.md'] });
  });

  it('propose_create rejects explicit notes when the integration is disabled', async () => {
    getProjects.mockReturnValue([{ id: 'base', name: 'Base', cwd: '/repo', connection: { type: 'local' } }]);
    const r = await handleAppTool('worktree.propose_create', { note: 'a.md' }, { projectId: 'base' });
    expect(r).toEqual({
      ok: false,
      error: 'cannot propose feature notes: this project has no feature note directory configured',
    });
    expect(send).not.toHaveBeenCalled();
    expect(listFeatureNotes).not.toHaveBeenCalled();
  });

  it('propose_create rejects unknown and ambiguous identifiers without opening the dialog', async () => {
    listFeatureNotes.mockResolvedValueOnce({ ok: true, notes: [] });
    const unknown = await handleAppTool('worktree.propose_create', { note: 'missing.md' }, { projectId: 'base' });
    expect(unknown).toEqual({ ok: false, error: 'feature note not found: missing.md' });

    listFeatureNotes.mockResolvedValueOnce({
      ok: true,
      notes: [{ path: 'one/same.md' }, { path: 'two/same.md' }],
    });
    const ambiguous = await handleAppTool('worktree.propose_create', { note: 'same.md' }, { projectId: 'base' });
    expect(ambiguous).toEqual({ ok: false, error: 'ambiguous feature note identifier: same.md' });
    expect(send).not.toHaveBeenCalled();
  });

  it('propose_create preserves listing failures when explicit notes require validation', async () => {
    listFeatureNotes.mockResolvedValue({ ok: false, error: 'remote permission denied' });
    const r = await handleAppTool('worktree.propose_create', { note: 'a.md' }, { projectId: 'base' });
    expect(r).toEqual({ ok: false, error: 'cannot list configured feature notes: remote permission denied' });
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
  it('app_skill.create writes content over a placeholder, returns finalName, fires onSkillsChanged', async () => {
    createSkill.mockResolvedValue({ name: 'my-skill' });
    updateSkill.mockResolvedValue({ ok: true, name: 'deploy-helper' });
    const r = await handleAppTool('app_skill.create', { content: '---\nname: deploy-helper\n---\nbody' });
    expect(r).toEqual({ ok: true, data: { name: 'deploy-helper' } });
    expect(updateSkill).toHaveBeenCalledWith('my-skill', '---\nname: deploy-helper\n---\nbody', expect.any(Function));
    expect(onSkillsChanged).toHaveBeenCalledTimes(1);
    expect(deleteSkill).not.toHaveBeenCalled();
  });

  it('app_skill.create rolls back the placeholder + no broadcast when updateSkill fails (e.g. name collision)', async () => {
    createSkill.mockResolvedValue({ name: 'my-skill' });
    updateSkill.mockResolvedValue({ ok: false, error: 'A skill named "x" already exists' });
    const r = await handleAppTool('app_skill.create', { content: '---\nname: x\n---\nb' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/already exists/);
    expect(deleteSkill).toHaveBeenCalledWith('my-skill'); // rolled back
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.create without content → ok:false, touches nothing', async () => {
    const r = await handleAppTool('app_skill.create', {});
    expect(r.ok).toBe(false);
    expect(createSkill).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.update writes by name, returns finalName, fires onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: old\n---\nb'); // exists → passes the guard
    updateSkill.mockResolvedValue({ ok: true, name: 'renamed' });
    const r = await handleAppTool('app_skill.update', { name: 'old', content: '---\nname: renamed\n---\nb' });
    expect(r).toEqual({ ok: true, data: { name: 'renamed' } });
    expect(updateSkill).toHaveBeenCalledWith('old', '---\nname: renamed\n---\nb', expect.any(Function));
    expect(onSkillsChanged).toHaveBeenCalledTimes(1);
  });

  it('app_skill.update on a non-existent skill → ok:false, never upserts (no create)', async () => {
    getSkill.mockResolvedValue(null); // skill does not exist
    const r = await handleAppTool('app_skill.update', { name: 'does-not-exist', content: '---\nname: does-not-exist\n---\nb' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not found/);
    expect(updateSkill).not.toHaveBeenCalled(); // must not fall through to the store's upsert
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.update on a locked skill → ok:false, never writes (holds in bypass mode)', async () => {
    getSkill.mockResolvedValue('---\nname: locked-one\n---\nb'); // exists
    isSkillLocked.mockReturnValue(true);
    const r = await handleAppTool('app_skill.update', { name: 'locked-one', content: '---\nname: locked-one\n---\nnew' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/locked/);
    expect(updateSkill).not.toHaveBeenCalled();
    expect(onSkillsChanged).not.toHaveBeenCalled();
  });

  it('app_skill.update surfaces store errors without firing onSkillsChanged', async () => {
    getSkill.mockResolvedValue('---\nname: old\n---\nb'); // exists → passes the guard
    updateSkill.mockResolvedValue({ ok: false, error: 'needs a name' });
    const r = await handleAppTool('app_skill.update', { name: 'old', content: '...' });
    expect(r.ok).toBe(false);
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
  const result = await handleAppTool('app_skill.update', { name: 'foo', content: '---\nname: foo\n---\nchanged' });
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
      const other = await notes.createUser('another-root', { title: 'Other', body: 'Private' });
      expect(await handleAppTool(NOTES_OP.LIST, {}, consultant)).toMatchObject({ ok: true, data: { notes: [{ id: own.id }] } });
      expect(await handleAppTool(NOTES_OP.GET, { id: own.id }, consultant)).toMatchObject({ ok: true, data: { body: own.body } });
      expect(await handleAppTool(NOTES_OP.GET, { id: other.id }, consultant)).toMatchObject({ ok: false });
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
