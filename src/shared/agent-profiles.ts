import { isAgentProvider, providerLabel } from './agent-providers';
import { codexWorkerPermission } from './codex-worker-permission';
import type { AgentProfile, AgentProvider, AppSettings } from './types';

export type ProfileRole = 'worker' | 'consultant';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function preferences(value: unknown) {
  const entry = record(value);
  const model = trimmed(entry.model);
  const effort = trimmed(entry.effort);
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

export function profileNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function normalizeAgentProfiles(value: unknown, strict = false): AgentProfile[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  const profiles: AgentProfile[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const entry = record(item);
    const id = trimmed(entry.id);
    const name = trimmed(entry.name);
    if (!id || !name || !isAgentProvider(entry.provider) || ids.has(id) || names.has(profileNameKey(name))) {
      if (strict) throw new Error('Agent profiles require a valid provider, stable ID and unique name.');
      continue;
    }
    ids.add(id);
    names.add(profileNameKey(name));
    const description = trimmed(entry.description);
    profiles.push({
      id, name, provider: entry.provider, ...preferences(entry),
      ...(description ? { description } : {}),
      worker: entry.worker === true, consultant: entry.consultant === true,
    });
  }
  return profiles;
}

export function migrateAgentSettings(value: object): Pick<AppSettings, 'agentProfiles' | 'codexWorkerPermission'> {
  const input = record(value);
  const workers = record(input.workerDefaults);
  const consultants = record(input.consultationDefaults);
  const profiles: AgentProfile[] = [];
  if (!Object.hasOwn(input, 'agentProfiles')) {
    for (const provider of new Set([...Object.keys(workers), ...Object.keys(consultants)])) {
      if (!isAgentProvider(provider)) continue;
      const worker = preferences(workers[provider]);
      const consultant = preferences(consultants[provider]);
      const same = worker.model === consultant.model && worker.effort === consultant.effort;
      const add = (suffix: string, prefs: ReturnType<typeof preferences>, worker: boolean, consultant: boolean) => {
        profiles.push({ id: `legacy-${provider}-${suffix.toLowerCase()}`, name: `${providerLabel(provider)} ${suffix}`, provider, ...prefs, worker, consultant });
      };
      if (worker.model || worker.effort) add(same ? 'Default' : 'Worker', worker, true, same);
      if (!same && (consultant.model || consultant.effort)) add('Consultant', consultant, false, true);
    }
  }
  const permission = input.codexWorkerPermission ?? record(workers.codex).nativePermission;
  return {
    ...(Object.hasOwn(input, 'agentProfiles') ? { agentProfiles: normalizeAgentProfiles(input.agentProfiles) }
      : profiles.length ? { agentProfiles: profiles } : {}),
    ...(permission === undefined ? {} : { codexWorkerPermission: codexWorkerPermission(permission) }),
  };
}

export function selectAgentProfile(
  profiles: readonly AgentProfile[] | undefined, role: ProfileRole, provider: AgentProvider | undefined, name?: string,
): AgentProfile | undefined {
  if (name !== undefined) {
    const selected = profiles?.find(profile => profileNameKey(profile.name) === profileNameKey(name));
    if (!selected) throw new Error(`Unknown agent profile: ${name.trim()}`);
    if (!selected[role]) throw new Error(`Agent profile does not support the ${role} role: ${selected.name}`);
    if (provider !== undefined && provider !== selected.provider) throw new Error('Agent profile provider does not match the requested provider');
    return selected;
  }
  const matches = profiles?.filter(profile => profile[role] && profile.provider === provider);
  return matches?.length === 1 ? matches[0] : undefined;
}

export function discoverAgentProfiles(
  profiles: readonly AgentProfile[] | undefined, role: ProfileRole, allowed: readonly AgentProvider[],
) {
  return (profiles ?? [])
    .filter(profile => profile[role] && allowed.includes(profile.provider))
    .map(({ id: _id, worker: _worker, consultant: _consultant, ...profile }) => profile);
}
