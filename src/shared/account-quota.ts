export const ACCOUNT_QUOTA_TTL_MS = 15 * 60_000;
/** Cache namespace for formatted quota segments. */
export const ACCOUNT_QUOTA_FORMAT_VERSION = 2;
export const ACCOUNT_QUOTA_WIRE = {
  REFRESH: 'refresh_account_quota',
  COMPLETE: 'account_quota_refresh_complete',
} as const;

export interface QuotaDescription {
  quotaDescription?: string;
}

/** Dispatcher generation carried by work that can produce account quota. */
export interface AccountQuotaEnvelope {
  accountGeneration?: number;
  accountChanged?: true;
  accountQuotaAt?: number;
}
