import type { AppSettings } from './types';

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
  return mergeValue(base, draft, latest) as AppSettings;
}
