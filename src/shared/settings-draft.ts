import type { AppSettings } from './types';
import { normalizeAgentProfiles, profileNameKey } from './agent-profiles';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, i) => equal(value, b[i]));
  }
  const left = asRecord(a);
  const right = asRecord(b);
  return !!left && !!right && Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

function mergeValue(base: unknown, draft: unknown, latest: unknown): unknown {
  if (equal(base, draft)) return latest;

  const before = asRecord(base);
  const after = asRecord(draft);
  if ((!before && !after) || (base !== undefined && !before) || (draft !== undefined && !after)) {
    return draft;
  }

  const current = asRecord(latest);
  const merged = { ...current };
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    const value = mergeValue(before?.[key], after?.[key], current?.[key]);
    if (value === undefined) delete merged[key];
    else Object.defineProperty(merged, key, { value, enumerable: true, configurable: true, writable: true });
  }
  if (!after && Object.keys(merged).length === 0) return undefined;
  return equal(merged, latest) ? latest : merged;
}

export function mergeSettingsDraft(base: AppSettings, draft: AppSettings, latest: AppSettings): AppSettings {
  const merged = mergeValue(base, draft, latest) as AppSettings;
  if (base.agentProfiles === undefined && draft.agentProfiles === undefined && latest.agentProfiles === undefined) return merged;
  const before = new Map(normalizeAgentProfiles(base.agentProfiles).map(profile => [profile.id, profile]));
  const edited = new Map(normalizeAgentProfiles(draft.agentProfiles, true).map(profile => [profile.id, profile]));
  const current = new Map(normalizeAgentProfiles(latest.agentProfiles).map(profile => [profile.id, profile]));
  const profiles = [];
  const names = new Set<string>();
  for (const id of new Set([...current.keys(), ...edited.keys()])) {
    const original = before.get(id);
    const change = edited.get(id);
    const saved = current.get(id);
    if (original && (!change || !saved)) continue;
    const profile = change && saved
      ? mergeValue(original, change, saved) as typeof change
      : equal(original, change) ? saved : change;
    if (!profile) continue;
    const name = profileNameKey(profile.name);
    if (names.has(name)) throw new Error(`An agent profile named "${profile.name}" already exists.`);
    names.add(name);
    profiles.push(profile);
  }
  return equal(profiles, merged.agentProfiles) ? merged : { ...merged, agentProfiles: profiles };
}
