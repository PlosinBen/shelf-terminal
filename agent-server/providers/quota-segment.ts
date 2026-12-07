import { isQuotaResetAt, UNLIMITED_QUOTA_DESCRIPTION } from '@shared/account-quota';
import type { StatusSegment } from './types';

interface QuotaWindow {
  remaining?: number;
  counts?: { used: number; limit: number };
  unlimited?: boolean;
  reset?: string | null;
  resetAt?: number | null;
  status?: 'warning' | 'critical';
}

/** Providers supply remaining as an unrounded fraction in [0, 1]. */
export function quotaSegment(label: string, window: QuotaWindow, now = Date.now()): StatusSegment {
  const { counts, remaining, reset, resetAt, status, unlimited } = window;
  let value = '—';
  let quotaDescription = 'Remaining quota unavailable';
  if (unlimited) {
    value = '∞';
    quotaDescription = UNLIMITED_QUOTA_DESCRIPTION;
  } else if (counts) {
    value = `${counts.used}/${counts.limit} (${Math.round(counts.used / counts.limit * 100)}%)`;
    quotaDescription = 'Used / limit (percent used)';
  } else if (remaining !== undefined) {
    value = `${Math.round(remaining * 100)}%`;
    quotaDescription = 'Percent remaining';
  }
  const severity = status === 'critical' || (remaining !== undefined && remaining <= 0.2)
    ? 'critical'
    : status === 'warning' || (remaining !== undefined && remaining <= 0.5)
      ? 'warning'
      : 'normal';
  const segment: StatusSegment = { text: `${label}: ${value}${reset ? ` ↻${reset}` : ''}`, severity, quotaDescription };
  if (!unlimited && isQuotaResetAt(resetAt) && resetAt > now) segment.resetAt = resetAt;
  return segment;
}

export function validQuotaFraction(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}
