import { describe, expect, it } from 'vitest';
import type { Project } from '@shared/projects';
import {
  PROJECTS_SCHEMA_VERSION,
  formatProjectsDocument,
  loadProjectsDocument,
} from './project-config-codec';

function project(id = 'project-a'): Project {
  return {
    id,
    name: 'Project A',
    cwd: '/repo/a',
    connection: { type: 'local' },
    maxTabs: 5,
    initScript: null,
    envPlain: {},
    defaultTabs: [{ name: 'Terminal' }],
    quickCommands: [],
    featureNoteDir: null,
    parentProjectId: null,
    worktreeBranch: null,
    baseBranch: null,
    agentViews: {},
  };
}

describe('project config loader', () => {
  it('preserves the retired directory for an existing child across configuration export and restore', () => {
    const oldChild = { ...project('legacy'), parentProjectId: 'project-a', featureNoteDir: '.agent/features' };
    const newChild = { ...project('modern'), parentProjectId: 'project-a' };
    delete newChild.featureNoteDir;
    const saved = formatProjectsDocument([project(), oldChild, newChild]);
    if (!saved.ok) throw new Error(saved.error.message);
    expect(loadProjectsDocument(saved.data)).toMatchObject({ ok: true,
      value: [{ id: 'project-a' }, { id: 'legacy', featureNoteDir: '.agent/features' }, { id: 'modern', featureNoteDir: null }] });
  });

  it('preserves an optional v6 terminal executable as a single string', () => {
    const selected = { ...project('custom-shell'), terminalShell: 'C:\\Program Files\\Git\\bin\\bash.exe' };
    const saved = formatProjectsDocument([project(), selected]);
    if (!saved.ok) throw new Error(saved.error.message);
    expect(loadProjectsDocument(saved.data)).toEqual({ ok: true, value: [project(), selected] });
  });

  it.each(['allowedAgentProviders'] as const)('round-trips omitted, empty and deduplicated %s lists', field => {
    const input: Project[] = [project(), { ...project('empty'), [field]: [] }, { ...project('enabled'), [field]: ['codex', 'claude', 'codex'] }];
    const saved = formatProjectsDocument(input);
    if (!saved.ok) throw new Error(saved.error.message);
    expect(loadProjectsDocument(saved.data)).toEqual({
      ok: true, value: [input[0], input[1], { ...project('enabled'), [field]: ['codex', 'claude'] }],
    });
  });

  it.each(['allowedAgentProviders'].flatMap(field =>
    [['unknown'], ['codex', 'constructor'], 'codex', null].map(value => ({ field, value })),
  ))('rejects invalid $field entries ($value)', ({ field, value }) => {
    const result = loadProjectsDocument(JSON.stringify({
      schemaVersion: PROJECTS_SCHEMA_VERSION,
      projects: [{ ...project(), [field]: value }],
    }));
    expect(result).toMatchObject({ ok: false, error: { stage: 'schema', context: `projects[0].${field}` } });
  });

  it.each([
    { worker: ['codex'], consultant: ['codex'], expectedWorker: true, expectedConsultant: true },
    { worker: ['codex'], consultant: ['claude'], expectedWorker: false, expectedConsultant: false },
    { worker: undefined, consultant: ['claude'], expectedWorker: false, expectedConsultant: true },
    { worker: [], consultant: undefined, expectedWorker: false, expectedConsultant: undefined },
    { worker: undefined, consultant: undefined, expectedWorker: false, expectedConsultant: undefined },
  ])('migrates legacy role grants without expanding either role ($worker, $consultant)', ({
    worker, consultant, expectedWorker, expectedConsultant,
  }) => {
    const loaded = loadProjectsDocument(JSON.stringify({ schemaVersion: 5, projects: [{
      ...project(), autopilotCreateWorktrees: true, autopilotProviders: worker, consultationProviders: consultant,
    }] }));
    if (!loaded.ok) throw new Error(loaded.error.message);
    const [migrated] = loaded.value;
    expect(migrated.allowedAgentProviders).toEqual(worker || consultant ? [...new Set([...(worker ?? []), ...(consultant ?? [])])] : undefined);
    expect(migrated.autopilotCreateWorktrees).toBe(expectedWorker);
    expect(migrated.allowConsultation).toBe(expectedConsultant);
  });

  it('normalizes a legacy v0 root array into canonical projects', () => {
    const result = loadProjectsDocument(JSON.stringify([{
      id: 'legacy',
      name: 'Legacy',
      cwd: '/repo/legacy',
      connection: { type: 'ssh', host: 'example.com', port: 22, user: 'ben' },
      maxTabs: 7,
    }]));

    expect(result).toEqual({
      ok: true,
      value: [{
        ...project('legacy'),
        name: 'Legacy',
        cwd: '/repo/legacy',
        connection: { type: 'ssh', host: 'example.com', port: 22, user: 'ben' },
        maxTabs: 7,
      }],
    });
  });

  it.each([0, 1, 2, 3, 4])('reads v%i and writes v6 without a legacy SSH password', version => {
    const { agentViews, ...base } = project();
    const ssh = { type: 'ssh', host: 'legacy-alias', port: 2222, user: 'ben' };
    const legacyFields = version === 4 ? { agentViews } : { agentSessionIds: {}, agentPrefs: {} };
    const startupFields = version < 2 ? { defaultAgentProvider: null, openAgentOnConnect: false } : {};
    const entry = { ...base, ...legacyFields, ...startupFields, connection: { ...ssh, password: 'legacy-secret' } };
    const loaded = loadProjectsDocument(JSON.stringify(version === 0 ? [entry] : {
      schemaVersion: version,
      projects: [entry],
    }));

    expect(loaded).toMatchObject({ ok: true, value: [{ ...project(), connection: ssh }] });
    if (loaded.ok) expect(loaded.sanitizedSource).not.toContain('legacy-secret');
    if (!loaded.ok) return;
    const saved = formatProjectsDocument(loaded.value);
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(JSON.parse(saved.data)).toEqual({
      schemaVersion: 6, projects: [{ ...project(), connection: ssh }],
    });
  });

  it('round-trips an alias with an optional identity and no user or port', () => {
    const input: Project = {
      ...project(), connection: { type: 'ssh', host: 'dev-alias', identityFile: '/keys/dev key' },
    };
    const saved = formatProjectsDocument([input]);
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(loadProjectsDocument(saved.data)).toEqual({ ok: true, value: [input] });
  });

  it('loads a current envelope from Uint8Array', () => {
    const input = project();
    const data = new TextEncoder().encode(JSON.stringify({
      schemaVersion: PROJECTS_SCHEMA_VERSION,
      projects: [input],
    }));

    expect(loadProjectsDocument(data)).toEqual({ ok: true, value: [input] });
  });

  it.each([
    ['malformed JSON', '{', 'parse'],
    ['wrong root shape', '{}', 'schema'],
    ['unsupported future version', JSON.stringify({ schemaVersion: PROJECTS_SCHEMA_VERSION + 1, projects: [] }), 'schema'],
    ['invalid connection', JSON.stringify([{
      id: 'bad', name: 'Bad', cwd: '/bad', connection: { type: 'ssh', host: 'x', port: 65536 }, maxTabs: 5,
    }]), 'schema'],
    ['duplicate id', JSON.stringify([
      { id: 'same', name: 'A', cwd: '/a', connection: { type: 'local' }, maxTabs: 5 },
      { id: 'same', name: 'B', cwd: '/b', connection: { type: 'local' }, maxTabs: 5 },
    ]), 'schema'],
  ])('rejects %s', (_label, data, stage) => {
    const result = loadProjectsDocument(data);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.stage).toBe(stage);
  });
});

describe('project config formatter', () => {
  it('does not serialize an SSH password even if a caller supplies one', () => {
    const connection = { type: 'ssh' as const, host: 'alias', user: 'ben', port: 22, password: 'fixture-secret' };
    const result = formatProjectsDocument([{ ...project(), connection }]);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).not.toContain('fixture-secret');
  });

  it('writes an empty canonical collection as a current envelope', () => {
    const result = formatProjectsDocument([]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.parse(result.data)).toEqual({
        schemaVersion: PROJECTS_SCHEMA_VERSION,
        projects: [],
      });
    }
  });

  it('round-trips canonical content and order', () => {
    const projects = [project('b'), project('a')];
    const formatted = formatProjectsDocument(projects);
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;

    expect(loadProjectsDocument(formatted.data)).toEqual({ ok: true, value: projects });
  });

  it('round-trips unknown provider ids as opaque data', () => {
    const input: Project = {
      ...project(),
      defaultTabs: [{ name: 'future-provider', kind: 'agent', provider: 'future-provider', sessionId: 'future-session' }],
      agentViews: {
        'session-1': { provider: 'retired-provider', prefs: {} },
        'future-session': { provider: 'future-provider', prefs: {
          model: 'future-model',
          permissionMode: 'custom',
          nativeMode: 'autopilot',
          nativePermission: 'allow-all',
        } },
      },
    };

    const formatted = formatProjectsDocument([input]);
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;

    expect(loadProjectsDocument(formatted.data)).toEqual({ ok: true, value: [input] });
  });

  it.each([true, false])('migrates a saved v1 provider regardless of openAgentOnConnect=%s', (openAgentOnConnect) => {
    const legacy = {
      ...project(),
      agentSessionIds: {}, agentPrefs: {},
      defaultTabs: [],
      defaultAgentProvider: 'claude',
      openAgentOnConnect,
    };
    const result = loadProjectsDocument(JSON.stringify({ schemaVersion: 1, projects: [legacy] }));

    expect(result).toMatchObject({
      ok: true,
      value: [{ defaultTabs: [
        { name: 'Claude', kind: 'agent', provider: 'claude' },
        { name: 'Terminal' },
      ] }],
    });
  });

  it.each([true, false])('ignores openAgentOnConnect=%s when v1 has no provider', (openAgentOnConnect) => {
    const legacy = {
      ...project(),
      agentSessionIds: {}, agentPrefs: {},
      defaultTabs: [],
      defaultAgentProvider: null,
      openAgentOnConnect,
    };
    const result = loadProjectsDocument(JSON.stringify({ schemaVersion: 1, projects: [legacy] }));

    expect(result).toMatchObject({ ok: true, value: [{ defaultTabs: [{ name: 'Terminal' }] }] });
  });

  it('rejects empty and duplicate-provider v2 startup lists', () => {
    const empty = loadProjectsDocument(JSON.stringify({
      schemaVersion: 2,
      projects: [{ ...project(), defaultTabs: [] }],
    }));
    expect(empty).toMatchObject({ ok: false, error: { context: 'projects[0].defaultTabs' } });

    const duplicate = loadProjectsDocument(JSON.stringify({ schemaVersion: 2, projects: [{
      ...project(),
      agentSessionIds: {}, agentPrefs: {},
      defaultTabs: [
        { name: 'one', kind: 'agent', provider: 'claude' },
        { name: 'two', kind: 'agent', provider: 'claude' },
      ],
    }] }));
    expect(duplicate).toMatchObject({
      ok: false,
      error: { context: 'projects[0].defaultTabs[1].provider' },
    });
  });

  it('rejects a runtime-invalid canonical value', () => {
    const invalid = { ...project(), maxTabs: 0 };

    const result = formatProjectsDocument([invalid]);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.context).toBe('projects[0].maxTabs');
  });
});

describe('persisted worktree availability', () => {
  it('round-trips unavailable worktrees without losing their last identity', () => {
    const value = { ...project(), worktreeState: { availability: 'missing' as const, identity: { checkoutPath: '/child', gitDir: '/repo/.git/worktrees/child', commonDir: '/repo/.git' } } };
    const formatted = formatProjectsDocument([value]);
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) throw new Error('format failed');
    const loaded = loadProjectsDocument(formatted.data);
    expect(loaded).toMatchObject({ ok: true, value: [value] });
  });
  it('rejects corrupted availability instead of silently enabling a project', () => {
    expect(loadProjectsDocument(JSON.stringify({ version: PROJECTS_SCHEMA_VERSION, projects: [{ ...project(), worktreeState: { availability: 'garbage', identity: null } }] })).ok).toBe(false);
  });
});


describe('Codex native prefs migration', () => {
  it.each([0, 1, 2])('migrates version %s once without changing other providers', (version) => {
    for (const [permissionMode, nativePermission, nativeApproval] of [
      ['default', ':workspace', 'on-request'],
      ['plan', ':read-only', 'never'],
      ['bypassPermissions', ':danger-full-access', 'never'],
    ]) {
      const input = { ...project(), ...(version < 2 ? { defaultAgentProvider: null, openAgentOnConnect: false } : {}),
        agentSessionIds: { codex: 'codex-session', claude: 'claude-session' },
        agentPrefs: { codex: { permissionMode, model: 'm', effort: 'ultra' }, claude: { permissionMode } } };
      const loaded = loadProjectsDocument(JSON.stringify(version === 0 ? [input] : { schemaVersion: version, projects: [input] }));
      expect(loaded).toMatchObject({ ok: true, value: [{ agentViews: {
        'codex-session': { provider: 'codex', prefs: { nativePermission, nativeApproval, model: 'm', effort: 'ultra' } }, 'claude-session': { provider: 'claude', prefs: { permissionMode } },
      } }] });
      if (!loaded.ok) throw new Error('load failed');
      expect(loaded.value[0].agentViews['codex-session'].prefs).not.toHaveProperty('permissionMode');
      expect(loaded.value[0].agentViews['codex-session'].prefs).not.toHaveProperty('nativeMode');
      const formatted = formatProjectsDocument(loaded.value);
      if (!formatted.ok) throw new Error('format failed');
      expect(JSON.parse(formatted.data).schemaVersion).toBe(6);
      expect(loadProjectsDocument(formatted.data)).toEqual(loaded);
    }
  });

  it('preserves existing native intent and rejects unknown legacy permissions', () => {
    const input = { ...project(), agentSessionIds: { codex: 'codex-session' }, agentPrefs: { codex: { permissionMode: 'plan', nativePermission: ':workspace', nativeApproval: 'untrusted' } } };
    expect(loadProjectsDocument(JSON.stringify({ schemaVersion: 2, projects: [input] }))).toMatchObject({
      ok: true, value: [{ agentViews: { 'codex-session': { provider: 'codex', prefs: { nativePermission: ':workspace', nativeApproval: 'untrusted' } } } }],
    });
    input.agentPrefs.codex.permissionMode = 'unknown';
    expect(loadProjectsDocument(JSON.stringify({ schemaVersion: 2, projects: [input] }))).toMatchObject({
      ok: false, error: { context: 'projects[0].agentPrefs.codex.permissionMode' },
    });
  });
});
