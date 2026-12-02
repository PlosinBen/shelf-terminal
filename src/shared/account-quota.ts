export const ACCOUNT_QUOTA_TTL_MS = 15 * 60_000;

/** Dispatcher generation carried by work that can produce account quota. */
export interface AccountQuotaEnvelope {
  accountGeneration?: number;
  accountChanged?: true;
  accountQuotaAt?: number;
}
