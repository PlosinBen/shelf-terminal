import type { AppSettings } from './types';
import { isAgentProvider } from './agent-providers';

export const CONSULTATION_DEFAULT_KEYS = ['model', 'effort'] as const;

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
  const merged = mergeValue(normalizeConsultationDefaults(base), normalizeConsultationDefaults(draft), latest) as AppSettings;
  return normalizeConsultationDefaults(merged);
}

export function normalizeConsultationDefaults(settings: AppSettings): AppSettings;
export function normalizeConsultationDefaults(settings: Partial<AppSettings>): Partial<AppSettings>;
export function normalizeConsultationDefaults(settings: Partial<AppSettings>): Partial<AppSettings> {
  if (!Object.hasOwn(settings, 'consultationDefaults')) return settings;
  const { consultationDefaults, ...otherSettings } = settings;
  const defaults: NonNullable<AppSettings['consultationDefaults']> = {};
  for (const [provider, entry] of Object.entries(asRecord(consultationDefaults) ?? {})) {
    const source = asRecord(entry);
    if (!isAgentProvider(provider) || !source) continue;
    const prefs: NonNullable<typeof defaults[typeof provider]> = {};
    for (const key of CONSULTATION_DEFAULT_KEYS) {
      const value = source[key];
      if (typeof value === 'string' && value.trim()) prefs[key] = value.trim();
    }
    if (Object.keys(prefs).length) defaults[provider] = prefs;
  }
  if (equal(defaults, consultationDefaults) && Object.keys(defaults).length) return settings;
  return { ...otherSettings, ...(Object.keys(defaults).length ? { consultationDefaults: defaults } : {}) };
}
