import { expect, it, vi } from 'vitest';
import { createMainProjectsRepository } from './projects-repository';
import { PROJECT_MUTATION as M } from '@shared/project-mutations';
import { formatProjectsDocument, loadProjectsDocument } from './project-config-codec';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import { applyProjectMutation } from './project-mutation';

it('persists the worker role and pending Create intent across recovery', async () => {
  let id = 0;
  const result = createMainProjectsRepository({ load: () => ({ ok: true, value: [] }), save: async () => ({ ok: true }) },
    () => `p${++id}`, { cleanup: async () => {} });
  if (!result.ok) throw new Error('fixture');
  const repo = result.repository;
  const base = { name: 'project', cwd: '/parent', maxTabs: 5, connection: { type: 'local' } } as const;
  const parent = await repo.add(base);
  const pendingWorktreePrefs = { model: 'selected-model', effort: 'high' };
  const child = await repo.add({ ...base, cwd: '/child', parentProjectId: parent.id, worktreeAgentSnapshotId: 'token',
    defaultTabs: [{ kind: 'agent', provider: 'codex', name: 'Codex' }] },
  { provider: 'codex', role: AUTOPILOT_WORKER_ROLE, prefs: {}, pendingWorktreePrefs, appPreferenceKeys: ['model'] });
  const sessionId = Object.keys(child.agentViews)[0];
  const snapshot = formatProjectsDocument(repo.getAll());
  expect(snapshot.ok).toBe(true);
  if (snapshot.ok) expect(loadProjectsDocument(snapshot.data)).toEqual({ ok: true, value: repo.getAll() });

  const confirm = (prefs: typeof pendingWorktreePrefs | { effort: string }) =>
    repo.mutate(child.id, { kind: M.CONFIRM_WORKTREE_PREFS, sessionId, prefs });
  await expect(repo.mutate(child.id, { kind: M.CONFIRM_WORKTREE_PREFS, sessionId, prefs: pendingWorktreePrefs,
    applied: {}, fallback: 'Model unavailable' })).rejects.toThrow('explicitly selected');
  await repo.mutate(child.id, { kind: M.AGENT_REPORT, sessionId, report: { currentModel: 'early-model' } });
  await repo.mutate(child.id, { kind: M.CLEAR_AGENT_PREF, sessionId, key: 'model', savedValue: pendingWorktreePrefs.model });
  await expect(confirm(pendingWorktreePrefs)).rejects.toThrow('changed during initialization');
  await confirm({ effort: 'high' });
  expect(repo.get(child.id)?.agentViews[sessionId]).toEqual({ provider: 'codex', role: AUTOPILOT_WORKER_ROLE, name: 'Codex', prefs: { effort: 'high' } });
});

it('creates a fresh worktree Agent with a same-provider preference snapshot', async () => {
  let id = 0;
  const result = createMainProjectsRepository({ load: () => ({ ok: true, value: [] }), save: async () => ({ ok: true }) }, () => `p${++id}`, { cleanup: async () => {} });
  if (!result.ok) throw new Error('fixture');
  const repo = result.repository;
  const parent = await repo.add({ name: 'parent', cwd: '/parent', maxTabs: 5, connection: { type: 'local' },
    defaultTabs: [{ kind: 'agent', provider: 'codex', name: 'Codex' }] });
  const source = Object.keys(parent.agentViews)[0];
  const prefs = { model: 'custom-model', effort: 'high', nativePermission: ':full-access', nativeApproval: 'never', nativeMode: 'default' };
  await repo.mutate(parent.id, { kind: M.AGENT_REPORT, sessionId: source, report: { confirmedPrefs: prefs } });
  const child = await repo.add({ name: 'child', cwd: '/child', maxTabs: 5, connection: { type: 'local' },
    parentProjectId: parent.id, worktreeAgentSourceSessionId: source,
    defaultTabs: [{ kind: 'agent', provider: 'codex', name: 'Codex' }] });
  const target = Object.keys(child.agentViews)[0];
  expect(target).not.toBe(source);
  expect(child.agentViews[target]).toEqual({ provider: 'codex', name: 'Codex', prefs });
  expect(child).not.toHaveProperty('worktreeAgentSourceSessionId');
  await repo.mutate(parent.id, { kind: M.AGENT_REPORT, sessionId: source, report: { confirmedPrefs: { effort: 'low' } } });
  expect(repo.get(child.id)!.agentViews[target].prefs).toEqual(prefs);
  await repo.mutate(child.id, { kind: M.AGENT_REPORT, sessionId: target, report: { confirmedPrefs: { model: 'child-model' } } });
  expect(repo.get(parent.id)!.agentViews[source].prefs.model).toBe('custom-model');
  for (const input of [
    { parentProjectId: parent.id, worktreeAgentSourceSessionId: 'missing', provider: 'codex' },
    { parentProjectId: parent.id, worktreeAgentSourceSessionId: source, provider: 'claude' },
    { parentProjectId: undefined, worktreeAgentSourceSessionId: source, provider: 'codex' },
  ]) {
    await expect(repo.add({ name: 'invalid', cwd: '/invalid', maxTabs: 5, connection: { type: 'local' },
      parentProjectId: input.parentProjectId, worktreeAgentSourceSessionId: input.worktreeAgentSourceSessionId,
      defaultTabs: [{ kind: 'agent', provider: input.provider, name: 'Agent' }] })).rejects.toThrow(/source/i);
  }
});

it('forgets unused metadata idempotently but refuses to forget a Default session', async () => {
  const result = createMainProjectsRepository({ load: () => ({ ok: true, value: [] }), save: async () => ({ ok: true }) }, () => 'p', { cleanup: async () => {} });
  if (!result.ok) throw new Error('fixture');
  const repo = result.repository;
  await repo.add({ name: 'p', cwd: '/p', maxTabs: 5, connection: { type: 'local' } });
  const created = await repo.mutate('p', { kind: M.CREATE_AGENT_VIEW, provider: 'claude' });
  if (!created.ok || !created.sessionId) throw new Error('fixture');
  const sessionId = created.sessionId;
  await repo.mutate('p', { kind: M.APPEND_DEFAULT_TAB, tab: { kind: 'agent', provider: 'claude', name: 'A', sessionId } });
  await expect(repo.mutate('p', { kind: M.FORGET_AGENT_VIEW, sessionId })).rejects.toThrow('Default');
  const before = repo.get('p')!.defaultTabs;
  await repo.mutate('p', { kind: M.EDIT, edits: [{ field: 'defaultTabs', before, value: [{ name: 'Terminal' }] }] });
  await repo.save({ ...repo.get('p')!, worktreeState: { availability: 'missing', identity: null } });
  await repo.mutate('p', { kind: M.FORGET_AGENT_VIEW, sessionId });
  expect(repo.get('p')!.agentViews).not.toHaveProperty(sessionId);
  await expect(repo.mutate('p', { kind: M.FORGET_AGENT_VIEW, sessionId })).resolves.toEqual({ ok: true });
});

it('keeps same-provider Views independent and saves references without copying preferences', async () => {
  const result = createMainProjectsRepository({ load: () => ({ ok: true, value: [] }), save: vi.fn(async () => ({ ok: true as const })) }, () => 'p', { cleanup: async () => {} });
  if (!result.ok) throw new Error('repository unavailable');
  const repo = result.repository;
  await repo.add({ name: 'p', cwd: '/p', maxTabs: 5, connection: { type: 'local' } });
  const create = () => repo.mutate('p', { kind: M.CREATE_AGENT_VIEW, provider: 'claude' });
  const a = await create();
  const b = await create();
  if (!a.ok || !b.ok || !a.sessionId || !b.sessionId) throw new Error('Missing created sessions');
  expect(a.sessionId).toBeTruthy();
  expect(b.sessionId).not.toBe(a.sessionId);
  await repo.mutate('p', { kind: M.AGENT_REPORT, sessionId: a.sessionId, report: { confirmedPrefs: { model: 'only-a' } } });
  for (const sessionId of [a.sessionId, b.sessionId, b.sessionId]) {
    await repo.mutate('p', { kind: M.APPEND_DEFAULT_TAB, tab: { kind: 'agent', provider: 'claude', name: sessionId, sessionId } });
  }
  const project = repo.get('p')!;
  expect(project.defaultTabs).toHaveLength(3);
  expect(project.agentViews[a.sessionId].prefs).toEqual({ model: 'only-a' });
  expect(project.agentViews[b.sessionId].prefs).toEqual({});
  const formatted = formatProjectsDocument([project]);
  expect(formatted.ok).toBe(true);
  if (formatted.ok) expect(loadProjectsDocument(formatted.data)).toEqual({ ok: true, value: [project] });
});

it('preserves latest View prefs through layout edits and creates a fresh identity for a provider change', async () => {
  const result = createMainProjectsRepository({ load: () => ({ ok: true, value: [] }), save: async () => ({ ok: true }) }, () => 'p', { cleanup: async () => {} });
  if (!result.ok) throw new Error('fixture');
  const repo = result.repository;
  const project = await repo.add({ name: 'p', cwd: '/p', maxTabs: 5, connection: { type: 'local' }, defaultTabs: [{ kind: 'agent', provider: 'claude', name: 'A' }] });
  const tab = project.defaultTabs[0];
  if (tab.kind !== 'agent' || !tab.sessionId) throw new Error('fixture');
  await repo.mutate('p', { kind: M.AGENT_REPORT, sessionId: tab.sessionId, report: { confirmedPrefs: { model: 'latest' } } });
  await repo.mutate('p', { kind: M.EDIT, edits: [{ field: 'defaultTabs', before: project.defaultTabs, value: [{ ...tab, name: 'renamed' }] }] });
  expect(repo.get('p')!.agentViews[tab.sessionId].prefs).toEqual({ model: 'latest' });
  const before = repo.get('p')!;
  await repo.mutate('p', { kind: M.EDIT, edits: [{ field: 'defaultTabs', before: before.defaultTabs, value: [{ ...tab, provider: 'codex' }] }] });
  const after = repo.get('p')!;
  const next = after.defaultTabs[0];
  if (next.kind !== 'agent' || !next.sessionId) throw new Error('fixture');
  expect(next.sessionId).not.toBe(tab.sessionId);
  expect(after.agentViews[next.sessionId]).toEqual({ provider: 'codex', name: 'A', prefs: {} });
  expect(after.agentViews[tab.sessionId].prefs).toEqual({ model: 'latest' });
  expect(() => applyProjectMutation(after, { kind: M.APPEND_DEFAULT_TAB, tab: { kind: 'agent', provider: 'claude', sessionId: 'missing', name: 'bad' } })).toThrow('binding');
  expect(formatProjectsDocument([after, { ...after, id: 'other' }]).ok).toBe(false);
});

it('allocates the first available project-local name while preserving legacy and explicit names', async () => {
  let id = 0;
  const result = createMainProjectsRepository({ load: () => ({ ok: true, value: [] }), save: async () => ({ ok: true }) },
    () => `p${++id}`, { cleanup: async () => {} });
  if (!result.ok) throw new Error('fixture');
  const repo = result.repository;
  const input = { name: 'Project', cwd: '/p', maxTabs: 8, connection: { type: 'local' } } as const;
  const project = await repo.add({ ...input, defaultTabs: [
    { kind: 'agent', provider: 'copilot', name: '' },
    { kind: 'agent', provider: 'claude', name: 'Copilot 2' },
    { kind: 'agent', provider: 'copilot', name: '' },
    { kind: 'agent', provider: 'codex', name: 'Copilot 2' },
  ] });
  expect(project.defaultTabs.map(tab => tab.name)).toEqual(['Copilot', 'Copilot 2', 'Copilot 3', 'Copilot 2']);
  const legacyViews = { ...project.agentViews, legacy: { provider: 'copilot', prefs: {} } };
  await repo.save({ ...project, agentViews: legacyViews });
  const create = (projectId: string) => repo.mutate(projectId, { kind: M.CREATE_AGENT_VIEW, provider: 'copilot' });
  await Promise.all([create(project.id), create(project.id)]);
  expect(Object.values(repo.get(project.id)!.agentViews).map(view => view.name))
    .toEqual(['Copilot', 'Copilot 2', 'Copilot 3', 'Copilot 2', undefined, 'Copilot 4', 'Copilot 5']);
  const other = await repo.add({ ...input, cwd: '/other' });
  await create(other.id);
  expect(Object.values(repo.get(other.id)!.agentViews).map(view => view.name)).toEqual(['Copilot']);
});

it('migrates all legacy provider data, including records not in Default, without changing history keys', () => {
  const legacy = { id: 'p', name: 'p', cwd: '/p', maxTabs: 5, connection: { type: 'local' },
    initScript: null, envPlain: {}, quickCommands: [], featureNoteDir: null,
    parentProjectId: null, worktreeBranch: null, baseBranch: null,
    defaultTabs: [{ name: 'A', kind: 'agent', provider: 'claude' }],
    agentSessionIds: { claude: 'history-a', retired: 'history-retired' },
    agentPrefs: { claude: { model: 'saved' }, retired: { effort: 'high' } } };
  const loaded = loadProjectsDocument(JSON.stringify({ schemaVersion: 3, projects: [legacy] }));
  expect(loaded).toMatchObject({ ok: true, value: [{ agentViews: {
    'history-a': { provider: 'claude', prefs: { model: 'saved' } },
    'history-retired': { provider: 'retired', prefs: { effort: 'high' } },
  } }] });
});
