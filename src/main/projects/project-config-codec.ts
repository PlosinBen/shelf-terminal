import { VersionedDocumentError, VersionedFile } from '../storage/versioned-file';
import { normalizeProjectTerminalShell } from '@shared/terminal-shell';
import { WorktreeAvailability, type WorktreeState } from '@shared/worktree';
import type { AgentPrefs, Connection, QuickCommand, TabTemplate } from '@shared/types';
import type { Project } from '@shared/projects';
import { CODEX_PROVIDER, isAgentProvider, providerLabel, readProviderAllowlist } from '@shared/agent-providers';
import { createHash } from 'node:crypto';
import { AUTOPILOT_WORKER_ROLE } from '@shared/autopilot';
import type { AgentViewConfig } from '@shared/projects';
import { WORKTREE_PREF_KEYS, readWorktreePrefsDraft } from '@shared/worktree-agent-prefs';

export const PROJECTS_SCHEMA_VERSION = 6 as const;

export type ProjectConfigCodecStage = 'decode' | 'parse' | 'schema' | 'format';
export type ProjectConfigRevision = 'legacy-v0' | 'v1' | 'v2' | 'v3' | 'v4' | 'v5' | 'v6' | 'unknown';

export interface ProjectConfigCodecError {
  readonly stage: ProjectConfigCodecStage;
  readonly revision: ProjectConfigRevision;
  readonly context: string;
  readonly message: string;
}

export type ProjectConfigLoadResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProjectConfigCodecError };

export type ProjectConfigFormatResult =
  | { readonly ok: true; readonly data: string }
  | { readonly ok: false; readonly error: ProjectConfigCodecError };

type UnknownRecord = Record<string, unknown>;
type ProjectShape = Exclude<ProjectConfigRevision, 'unknown'>;

class SchemaIssue extends Error {
  constructor(readonly context: string, message: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(record: UnknownRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function requireString(record: UnknownRecord, key: string, context: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new SchemaIssue(`${context}.${key}`, 'expected string');
  return value;
}

function nullableString(
  record: UnknownRecord,
  key: string,
  context: string,
  shape: ProjectShape,
): string | null {
  if (!hasOwn(record, key)) {
    if (shape === 'legacy-v0') return null;
    throw new SchemaIssue(`${context}.${key}`, 'missing current field');
  }
  const value = record[key];
  if (value === null || typeof value === 'string') return value;
  throw new SchemaIssue(`${context}.${key}`, 'expected string or null');
}

function stringRecord(value: unknown, context: string): Record<string, string> {
  if (!isRecord(value)) throw new SchemaIssue(context, 'expected object');
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') throw new SchemaIssue(`${context}.${key}`, 'expected string');
    result[key] = entry;
  }
  return result;
}

function optionalStringRecord(
  record: UnknownRecord,
  key: string,
  context: string,
  shape: ProjectShape,
): Record<string, string> {
  if (!hasOwn(record, key)) {
    if (shape === 'legacy-v0') return {};
    throw new SchemaIssue(`${context}.${key}`, 'missing current field');
  }
  return stringRecord(record[key], `${context}.${key}`);
}

function normalizeConnection(value: unknown, context: string): Connection {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new SchemaIssue(context, 'expected connection object');
  }
  switch (value.type) {
    case 'local':
      return { type: 'local' };
    case 'ssh': {
      const host = requireString(value, 'host', context);
      const user = value.user === undefined ? undefined : requireString(value, 'user', context);
      const identityFile = value.identityFile === undefined
        ? undefined : requireString(value, 'identityFile', context);
      const port = value.port;
      if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) {
        throw new SchemaIssue(`${context}.port`, 'expected valid TCP port');
      }
      const idleShutdownMinutes = value.idleShutdownMinutes;
      if (idleShutdownMinutes !== undefined
        && (!Number.isInteger(idleShutdownMinutes) || (idleShutdownMinutes as number) < 0)) {
        throw new SchemaIssue(`${context}.idleShutdownMinutes`, 'expected non-negative integer');
      }
      return {
        type: 'ssh',
        host,
        ...(port === undefined ? {} : { port }),
        ...(user === undefined ? {} : { user }),
        ...(identityFile === undefined ? {} : { identityFile }),
        ...(idleShutdownMinutes === undefined ? {} : { idleShutdownMinutes: idleShutdownMinutes as number }),
      };
    }
    case 'wsl':
      return { type: 'wsl', distro: requireString(value, 'distro', context) };
    case 'docker':
      return { type: 'docker', container: requireString(value, 'container', context) };
    default:
      throw new SchemaIssue(`${context}.type`, `unsupported connection type ${value.type}`);
  }
}

function normalizeTabTemplate(value: unknown, context: string, allowAgent: boolean): TabTemplate {
  if (!isRecord(value)) throw new SchemaIssue(context, 'expected tab template object');
  const name = requireString(value, 'name', context);
  const cmd = value.cmd;
  const color = value.color;
  const kind = value.kind;
  const url = value.url;
  const provider = value.provider;
  if (cmd !== undefined && typeof cmd !== 'string') throw new SchemaIssue(`${context}.cmd`, 'expected string');
  if (color !== undefined && typeof color !== 'string') throw new SchemaIssue(`${context}.color`, 'expected string');
  if (kind !== undefined && kind !== 'terminal' && kind !== 'web' && !(allowAgent && kind === 'agent')) {
    throw new SchemaIssue(`${context}.kind`, allowAgent ? 'expected terminal, web, or agent' : 'expected terminal or web');
  }
  if (url !== undefined && typeof url !== 'string') throw new SchemaIssue(`${context}.url`, 'expected string');
  if (provider !== undefined && typeof provider !== 'string') {
    throw new SchemaIssue(`${context}.provider`, 'expected string');
  }
  const base = { name, ...(color === undefined ? {} : { color }) };
  if (kind === 'agent') {
    if (typeof provider !== 'string' || provider.length === 0) {
      throw new SchemaIssue(`${context}.provider`, 'expected non-empty string');
    }
    if (cmd !== undefined || url !== undefined) {
      throw new SchemaIssue(context, 'agent template must not contain cmd or url');
    }
    const sessionId = value.sessionId;
    if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId.trim())) {
      throw new SchemaIssue(`${context}.sessionId`, 'expected non-empty string');
    }
    return { ...base, kind: 'agent', provider, ...(sessionId === undefined ? {} : { sessionId: sessionId as string }) };
  }
  if (kind === 'web') {
    if (cmd !== undefined || provider !== undefined) {
      throw new SchemaIssue(context, 'web template must not contain cmd or provider');
    }
    return { ...base, kind: 'web', ...(url === undefined ? {} : { url }) };
  }
  if (url !== undefined || provider !== undefined) {
    throw new SchemaIssue(context, 'terminal template must not contain url or provider');
  }
  return { ...base, ...(cmd === undefined ? {} : { cmd }) };
}

function normalizeQuickCommand(value: unknown, context: string): QuickCommand {
  if (!isRecord(value)) throw new SchemaIssue(context, 'expected quick command object');
  return {
    label: requireString(value, 'label', context),
    command: requireString(value, 'command', context),
    target: requireString(value, 'target', context),
  };
}

function objectArray<T>(
  record: UnknownRecord,
  key: string,
  context: string,
  shape: ProjectShape,
  normalize: (value: unknown, context: string) => T,
): T[] {
  if (!hasOwn(record, key)) {
    if (shape === 'legacy-v0') return [];
    throw new SchemaIssue(`${context}.${key}`, 'missing current field');
  }
  const value = record[key];
  if (!Array.isArray(value)) throw new SchemaIssue(`${context}.${key}`, 'expected array');
  return value.map((entry, index) => normalize(entry, `${context}.${key}[${index}]`));
}

function normalizeAgentPrefs(value: unknown, context: string): AgentPrefs {
  if (!isRecord(value)) throw new SchemaIssue(context, 'expected agent preferences object');
  const result: AgentPrefs = {};
  for (const key of ['model', 'effort', 'permissionMode', 'nativeMode', 'nativePermission', 'nativeApproval'] as const) {
    const entry = value[key];
    if (entry !== undefined && typeof entry !== 'string') {
      throw new SchemaIssue(`${context}.${key}`, 'expected string');
    }
    if (entry !== undefined) result[key] = entry;
  }
  return result;
}

const LEGACY_CODEX_PERMISSIONS: Readonly<Record<string, Pick<AgentPrefs, 'nativePermission' | 'nativeApproval'>>> = {
  default: { nativePermission: ':workspace', nativeApproval: 'on-request' },
  plan: { nativePermission: ':read-only', nativeApproval: 'never' },
  bypassPermissions: { nativePermission: ':danger-full-access', nativeApproval: 'never' },
};

function agentPrefsRecord(
  record: UnknownRecord,
  context: string,
  shape: ProjectShape,
): Record<string, AgentPrefs> {
  if (!hasOwn(record, 'agentPrefs')) {
    if (shape === 'legacy-v0') return {};
    throw new SchemaIssue(`${context}.agentPrefs`, 'missing current field');
  }
  const value = record.agentPrefs;
  if (!isRecord(value)) throw new SchemaIssue(`${context}.agentPrefs`, 'expected object');
  const result: Record<string, AgentPrefs> = {};
  for (const [key, entry] of Object.entries(value)) {
    const prefContext = `${context}.agentPrefs.${key}`;
    const prefs = normalizeAgentPrefs(entry, prefContext);
    if (key === CODEX_PROVIDER && prefs.permissionMode !== undefined) {
      if (shape === 'v3') throw new SchemaIssue(`${prefContext}.permissionMode`, 'legacy Codex permission in current schema');
      const migration = Object.hasOwn(LEGACY_CODEX_PERMISSIONS, prefs.permissionMode)
        ? LEGACY_CODEX_PERMISSIONS[prefs.permissionMode] : undefined;
      if (!migration) throw new SchemaIssue(`${prefContext}.permissionMode`, 'unknown legacy Codex permission');
      prefs.nativePermission ??= migration.nativePermission;
      prefs.nativeApproval ??= migration.nativeApproval;
      delete prefs.permissionMode;
    }
    result[key] = prefs;
  }
  return result;
}

function normalizeProject(value: unknown, index: number, shape: ProjectShape): Project {
  const context = `projects[${index}]`;
  if (!isRecord(value)) throw new SchemaIssue(context, 'expected project object');
  const current = shape === 'v4' || shape === 'v5' || shape === 'v6';
  const typedTabs = shape === 'v2' || shape === 'v3' || current;

  const maxTabs = value.maxTabs;
  if (!Number.isInteger(maxTabs) || (maxTabs as number) <= 0) {
    throw new SchemaIssue(`${context}.maxTabs`, 'expected positive integer');
  }
  if (typedTabs && (hasOwn(value, 'defaultAgentProvider') || hasOwn(value, 'openAgentOnConnect'))) {
    throw new SchemaIssue(context, 'current project must not contain legacy agent startup fields');
  }
  const openAgentOnConnect = value.openAgentOnConnect;
  if ((shape === 'legacy-v0' || shape === 'v1')) {
    if (!hasOwn(value, 'openAgentOnConnect')) {
      if (shape === 'v1') throw new SchemaIssue(`${context}.openAgentOnConnect`, 'missing v1 field');
    } else if (typeof openAgentOnConnect !== 'boolean') {
      throw new SchemaIssue(`${context}.openAgentOnConnect`, 'expected boolean');
    }
  }

  let legacyProvider: string | null = null;
  if ((shape === 'legacy-v0' || shape === 'v1')) {
    legacyProvider = nullableString(value, 'defaultAgentProvider', context, shape);
  }
  const parsedTabs = objectArray(
    value,
    'defaultTabs',
    context,
    shape,
    (entry, entryContext) => normalizeTabTemplate(entry, entryContext, typedTabs),
  );
  if (typedTabs && parsedTabs.length === 0) {
    throw new SchemaIssue(`${context}.defaultTabs`, 'expected at least one tab template');
  }
  const baseTabs: TabTemplate[] = parsedTabs.length > 0 ? parsedTabs : [{ name: 'Terminal' }];
  const defaultTabs: TabTemplate[] = legacyProvider === null
    ? baseTabs
    : [{
      name: isAgentProvider(legacyProvider) ? providerLabel(legacyProvider) : legacyProvider,
      kind: 'agent',
      provider: legacyProvider,
    }, ...baseTabs];
  const providers = new Set<string>();
  for (let tabIndex = 0; tabIndex < defaultTabs.length; tabIndex++) {
    const tab = defaultTabs[tabIndex];
    if (tab.kind !== 'agent') continue;
    if (!current && providers.has(tab.provider)) {
      throw new SchemaIssue(`${context}.defaultTabs[${tabIndex}].provider`, `duplicate agent provider ${tab.provider}`);
    }
    providers.add(tab.provider);
  }

  const agentViews: Record<string, AgentViewConfig> = Object.create(null);
  let canonicalTabs = defaultTabs;
  if (current) {
    if (hasOwn(value, 'agentSessionIds') || hasOwn(value, 'agentPrefs')) throw new SchemaIssue(context, 'legacy Agent maps in current schema');
    if (!isRecord(value.agentViews)) throw new SchemaIssue(`${context}.agentViews`, 'expected object');
    for (const [sessionId, entry] of Object.entries(value.agentViews)) {
      if (!sessionId.trim() || !isRecord(entry)) throw new SchemaIssue(`${context}.agentViews.${sessionId}`, 'invalid Agent record');
      const provider = requireString(entry, 'provider', `${context}.agentViews.${sessionId}`);
      if (!provider.trim()) throw new SchemaIssue(`${context}.agentViews.${sessionId}.provider`, 'empty provider');
      const prefs = normalizeAgentPrefs(entry.prefs, `${context}.agentViews.${sessionId}.prefs`);
      if (provider === CODEX_PROVIDER && prefs.permissionMode !== undefined) throw new SchemaIssue(context, 'legacy Codex permission in current schema');
      const pending = entry.pendingWorktreePrefs === undefined ? undefined : readWorktreePrefsDraft(entry.pendingWorktreePrefs);
      if (pending && (pending.model === null || pending.effort === null)) {
        throw new SchemaIssue(context, 'invalid pending worktree preferences');
      }
      const sources = entry.appPreferenceKeys;
      if (sources !== undefined && (!Array.isArray(sources) || sources.some(key => !WORKTREE_PREF_KEYS.includes(key) || !pending?.[key as keyof typeof pending]))) {
        throw new SchemaIssue(context, 'invalid app preference keys');
      }
      const name = entry.name === undefined ? undefined : requireString(entry, 'name', `${context}.agentViews.${sessionId}`);
      if (name !== undefined && !name.trim()) throw new SchemaIssue(context, 'empty Agent View name');
      agentViews[sessionId] = { provider, prefs, ...(entry.role === AUTOPILOT_WORKER_ROLE ? { role: AUTOPILOT_WORKER_ROLE } : {}), ...(name !== undefined ? { name } : {}), ...(sources?.length ? { appPreferenceKeys: sources } : {}), ...(typeof entry.workerFallback === "string" ? { workerFallback: entry.workerFallback } : {}), ...(pending ? {
        pendingWorktreePrefs: { ...(pending.model ? { model: pending.model } : {}), ...(pending.effort ? { effort: pending.effort } : {}) },
      } : {}) };
    }
  } else {
    const sessions = optionalStringRecord(value, 'agentSessionIds', context, shape);
    const prefs = agentPrefsRecord(value, context, shape);
    const providerSessions = new Map<string, string>();
    for (const provider of new Set([...providers, ...Object.keys(sessions), ...Object.keys(prefs)])) {
      const sessionId = sessions[provider] || `migrated-${createHash('sha256').update(JSON.stringify([value.id, provider])).digest('hex')}`;
      if (Object.hasOwn(agentViews, sessionId)) throw new SchemaIssue(`${context}.agentSessionIds.${provider}`, 'duplicate session owner');
      agentViews[sessionId] = { provider, prefs: prefs[provider] ?? {} };
      providerSessions.set(provider, sessionId);
    }
    canonicalTabs = defaultTabs.map(tab => tab.kind === 'agent' ? { ...tab, sessionId: providerSessions.get(tab.provider)! } : tab);
  }
  const seenSessions = new Set<string>();
  const readProviders = (field: string) => {
    try {
      return readProviderAllowlist(value[field], field);
    } catch (error) {
      throw new SchemaIssue(`${context}.${field}`, (error as Error).message);
    }
  };
  let allowedAgentProviders = shape === 'v6' ? readProviders('allowedAgentProviders') : undefined;
  let autopilotCreateWorktrees = value.autopilotCreateWorktrees;
  let allowConsultation = shape === 'v6' ? value.allowConsultation : undefined;
  if (allowConsultation !== undefined && typeof allowConsultation !== 'boolean') {
    throw new SchemaIssue(`${context}.allowConsultation`, 'expected boolean');
  }
  if (shape !== 'v6') {
    const consultation = readProviders('consultationProviders');
    const autopilot = readProviders('autopilotProviders');
    allowedAgentProviders = consultation || autopilot ? [...new Set([...(autopilot ?? []), ...(consultation ?? [])])] : undefined;
    const expands = (previous: typeof autopilot) => !allowedAgentProviders
      || allowedAgentProviders.some(provider => !previous?.includes(provider));
    if (autopilotCreateWorktrees === true && (!autopilot?.length || expands(autopilot))) autopilotCreateWorktrees = false;
    if (consultation?.length) allowConsultation = !expands(consultation);
  }
  if (value.autopilotCreateWorktrees !== undefined && (typeof value.autopilotCreateWorktrees !== 'boolean' || value.parentProjectId)) {
    throw new SchemaIssue(`${context}.autopilotCreateWorktrees`, 'expected a main project and a boolean');
  }
  if (value.longTermWorktree !== undefined && (typeof value.longTermWorktree !== 'boolean' || !value.parentProjectId)) {
    throw new SchemaIssue(`${context}.longTermWorktree`, 'expected a worktree child and a boolean');
  }
  if (value.pinned !== undefined && typeof value.pinned !== 'boolean') {
    throw new SchemaIssue(`${context}.pinned`, 'expected boolean');
  }
  for (const [tabIndex, tab] of canonicalTabs.entries()) {
    if (tab.kind !== 'agent') continue;
    if (!tab.sessionId || agentViews[tab.sessionId]?.provider !== tab.provider || seenSessions.has(tab.sessionId)) {
      throw new SchemaIssue(`${context}.defaultTabs[${tabIndex}].sessionId`, 'missing, duplicate or mismatched Agent binding');
    }
    seenSessions.add(tab.sessionId);
  }

  const terminalShell = shape === 'v6' && value.terminalShell !== undefined
    ? normalizeProjectTerminalShell(requireString(value, 'terminalShell', context))
    : undefined;
  return {
    id: requireString(value, 'id', context),
    name: requireString(value, 'name', context),
    cwd: requireString(value, 'cwd', context),
    connection: normalizeConnection(value.connection, `${context}.connection`),
    maxTabs: maxTabs as number,
    initScript: nullableString(value, 'initScript', context, shape),
    ...(terminalShell !== undefined ? { terminalShell } : {}),
    envPlain: optionalStringRecord(value, 'envPlain', context, shape),
    defaultTabs: canonicalTabs,
    quickCommands: objectArray(value, 'quickCommands', context, shape, normalizeQuickCommand),
    featureNoteDir: hasOwn(value, 'featureNoteDir') ? nullableString(value, 'featureNoteDir', context, shape) : null,
    parentProjectId: nullableString(value, 'parentProjectId', context, shape),
    ...(value.pinned === true ? { pinned: true } : {}),
    ...(value.longTermWorktree === true ? { longTermWorktree: true } : {}),
    ...(typeof autopilotCreateWorktrees === 'boolean' ? { autopilotCreateWorktrees } : {}),
    ...(allowedAgentProviders !== undefined ? { allowedAgentProviders } : {}),
    ...(typeof allowConsultation === 'boolean' ? { allowConsultation } : {}),
    worktreeBranch: nullableString(value, 'worktreeBranch', context, shape),
    ...(value.worktreeState !== undefined ? { worktreeState: worktreeState(value.worktreeState) } : {}),
    baseBranch: nullableString(value, 'baseBranch', context, shape),
    agentViews,
  };
}

function worktreeState(value: unknown): WorktreeState | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object') throw new SchemaIssue('worktreeState', 'expected object or null');
  const state = value as Record<string, unknown>;
  if (state.availability !== WorktreeAvailability.VALID && state.availability !== WorktreeAvailability.MISSING) throw new SchemaIssue('worktreeState.availability', 'invalid availability');
  let identity: WorktreeState['identity'] = null;
  if (state.identity !== null) {
    if (!state.identity || typeof state.identity !== 'object') throw new SchemaIssue('worktreeState.identity', 'invalid identity');
    const item = state.identity as Record<string, unknown>;
    identity = {
      checkoutPath: requireString(item, 'checkoutPath', 'worktreeState.identity'),
      gitDir: requireString(item, 'gitDir', 'worktreeState.identity'),
      commonDir: requireString(item, 'commonDir', 'worktreeState.identity'),
    };
  }
  return { availability: state.availability, identity };
}

function normalizeProjects(
  values: readonly unknown[],
  revision: Exclude<ProjectConfigRevision, 'unknown'>,
): ProjectConfigLoadResult<readonly Project[]> {
  try {
    const projects = values.map((value, index) => normalizeProject(value, index, revision));
    const ids = new Set<string>();
    const sessions = new Set<string>();
    for (let index = 0; index < projects.length; index++) {
      const id = projects[index].id;
      if (ids.has(id)) throw new SchemaIssue(`projects[${index}].id`, `duplicate project id ${id}`);
      ids.add(id);
      for (const sessionId of Object.keys(projects[index].agentViews)) {
        if (sessions.has(sessionId)) throw new SchemaIssue(`projects[${index}].agentViews.${sessionId}`, 'duplicate session owner');
        sessions.add(sessionId);
      }
    }
    return { ok: true, value: projects };
  } catch (error) {
    const issue = error instanceof SchemaIssue
      ? error
      : new SchemaIssue('projects', error instanceof Error ? error.message : String(error));
    return {
      ok: false,
      error: {
        stage: 'schema',
        revision,
        context: issue.context,
        message: issue.message,
      },
    };
  }
}

type LoadedProjectDocument =
  | { readonly ok: true; readonly value: readonly Project[]; readonly sanitizedSource?: string }
  | { readonly ok: false; readonly error: ProjectConfigCodecError };

function loadSourceProjects(
  entries: unknown[],
  revision: ProjectShape,
  source: unknown,
): LoadedProjectDocument {
  const loaded = normalizeProjects(entries, revision);
  if (!loaded.ok) return loaded;
  let removedPassword = false;
  for (const entry of entries) {
    if (isRecord(entry) && isRecord(entry.connection) && entry.connection.type === 'ssh'
      && hasOwn(entry.connection, 'password')) {
      delete entry.connection.password;
      removedPassword = true;
    }
  }
  return removedPassword ? { ...loaded, sanitizedSource: JSON.stringify(source, null, 2) } : loaded;
}

const projectsFile = new VersionedFile<readonly Project[], LoadedProjectDocument>({
  version: PROJECTS_SCHEMA_VERSION,
  payloadKey: 'projects',
  indentation: 2,
  legacyVersions: [1, 2, 3, 4, 5],
  migrateUnversioned(value) {
    if (Array.isArray(value)) return loadSourceProjects(value, 'legacy-v0', value);
    throw new VersionedDocumentError('schema', 'expected legacy project array or versioned project document');
  },
  decode(envelope, version) {
    const revision = `v${version}` as ProjectShape;
    if (!Array.isArray(envelope.projects)) {
      return {
        ok: false,
        error: { stage: 'schema', revision, context: 'projects', message: 'expected array' },
      };
    }
    return loadSourceProjects(envelope.projects, revision, envelope);
  },
  encode(projects) {
    const validated = normalizeProjects(projects, 'v6');
    if (!validated.ok) {
      throw new VersionedDocumentError('format', validated.error.message, validated.error.context);
    }
    return validated.value;
  },
});

export function loadProjectsDocument(data: string | Uint8Array): LoadedProjectDocument {
  try {
    return projectsFile.decode(data);
  } catch (error) {
    if (!(error instanceof VersionedDocumentError)) throw error;
    return {
      ok: false,
      error: { stage: error.stage, revision: 'unknown', context: error.context, message: error.message },
    };
  }
}

export function formatProjectsDocument(projects: readonly Project[]): ProjectConfigFormatResult {
  try {
    return { ok: true, data: projectsFile.encode(projects) };
  } catch (error) {
    if (!(error instanceof VersionedDocumentError)) throw error;
    return {
      ok: false,
      error: { stage: error.stage, revision: 'v6', context: error.context, message: error.message },
    };
  }
}
