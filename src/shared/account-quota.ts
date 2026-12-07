export const ACCOUNT_QUOTA_TTL_MS = 15 * 60_000;
/** Cache namespace for formatted quota segments. */
export const ACCOUNT_QUOTA_FORMAT_VERSION = 3;
export const UNLIMITED_QUOTA_DESCRIPTION = 'Unlimited quota';
export const ACCOUNT_QUOTA_WIRE = {
  REFRESH: 'refresh_account_quota',
  COMPLETE: 'account_quota_refresh_complete',
} as const;

export interface QuotaDescription {
  quotaDescription?: string;
  /** Absolute reset time as Unix epoch milliseconds. */
  resetAt?: number;
}

export function isQuotaResetAt(value: unknown): value is number {
  // ECMAScript Date's maximum representable epoch in milliseconds.
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 8.64e15;
}

/** Dispatcher generation carried by work that can produce account quota. */
export interface AccountQuotaEnvelope {
  accountGeneration?: number;
  accountChanged?: true;
  accountQuotaAt?: number;
}
