export const ACCOUNT_QUOTA_TTL_MS = 15 * 60_000;
export const ACCOUNT_QUOTA_WIRE = {
  REFRESH: 'refresh_account_quota',
  COMPLETE: 'account_quota_refresh_complete',
} as const;

/** Dispatcher generation carried by work that can produce account quota. */
export interface AccountQuotaEnvelope {
  accountGeneration?: number;
  accountChanged?: true;
  accountQuotaAt?: number;
}
