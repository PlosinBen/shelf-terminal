// Copilot ACCOUNT-level credit/quota. ACP session usage is not account quota,
// so we fetch the account
// premium-request quota out-of-band via the copilot SDK's `account.getQuota` and
// surface it as a status segment. Authenticated purely via config-home
// (`COPILOT_HOME` + `useLoggedInUser`) — NO token is read or passed, so the
// device-scoped-auth / provider boundary is preserved (Shelf only hands a PATH).
import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import { COPILOT_PROVIDER } from '@shared/agent-providers';
import { ACCOUNT_QUOTA_FORMAT_VERSION, ACCOUNT_QUOTA_TTL_MS } from '@shared/account-quota';
import { resolveCopilotBinary, copilotEnv } from './helpers';
import { serverLog } from '../../server-logger';
import type { ModelCacheClient, SendFn, StatusSegment } from '../types';
import { formatResetCountdown } from '../types';
import { quotaSegment, validQuotaFraction } from '../quota-segment';

const CREDIT_CACHE_KEY = `account-credit:v${ACCOUNT_QUOTA_FORMAT_VERSION}`;

interface CachedCredit { segment: StatusSegment | null; fetchedAt: number }

/**
 * Normalize Copilot's `account.getQuota` result when a premium snapshot exists.
 * Only `premium_interactions` is surfaced (chat/completions are unlimited-entitlement).
 */
export function normalizeCredit(quota: unknown): StatusSegment | null {
  const p = (quota as {
    quotaSnapshots?: Record<string, {
      isUnlimitedEntitlement?: boolean; usedRequests?: number; entitlementRequests?: number; remainingPercentage?: number;
      resetDate?: string;
    } | undefined>;
  } | undefined)?.quotaSnapshots?.premium_interactions;
  if (!p) return null;
  const resetAt = typeof p.resetDate === 'string' ? Date.parse(p.resetDate) : NaN;
  const reset = Number.isFinite(resetAt) ? formatResetCountdown(resetAt) : null;
  if (p.isUnlimitedEntitlement === true) return quotaSegment('premium', { unlimited: true });
  const { usedRequests: used, entitlementRequests: limit, remainingPercentage } = p;
  const counts = typeof used === 'number' && Number.isFinite(used) && used >= 0
    && typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? { used, limit } : undefined;
  const fraction = typeof remainingPercentage === 'number' ? remainingPercentage / 100 : undefined;
  const remaining = validQuotaFraction(fraction) ? fraction
    : counts ? Math.max(0, counts.limit - counts.used) / counts.limit : undefined;
  // Date-only snapshots retain the compact countdown but do not identify an exact instant.
  const hasExplicitTimeZone = p.resetDate && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(p.resetDate);
  return quotaSegment('premium', { counts, remaining, reset, resetAt: hasExplicitTimeZone ? resetAt : undefined });
}

/**
 * Fetch the premium-request quota via the copilot SDK (`account.getQuota`),
 * authenticated via the app's config-home (`COPILOT_HOME` + `useLoggedInUser`, no
 * token). Returns a segment, or null when the snapshot is unavailable.
 * Fail-quiet. Spawns a TRANSIENT copilot process (SDK RPC ≠ the ACP session) and
 * stops it — so keep the caller TTL-gated (see refreshCopilotCredit).
 */
export async function fetchCopilotCredit(appId: string | undefined): Promise<StatusSegment | null> {
  const bin = resolveCopilotBinary();
  if (!bin || !appId) return null;
  let client: CopilotClient | undefined;
  try {
    client = new CopilotClient({
      mode: 'coding-agent',
      runtime: RuntimeConnection.forSpawnedStdio({
        path: bin,
        env: copilotEnv(appId) as Record<string, string | undefined>,
      }),
      github: { useLoggedInUser: true },
    });
    await client.start();
    const quota = await client.rpc.account.getQuota({});
    return normalizeCredit(quota);
  } catch (err) {
    serverLog('warn', 'copilot-credit', `getQuota failed: ${(err as Error)?.message ?? err}`);
    return null;
  } finally {
    try { await client?.stop(); } catch { /* best-effort teardown */ }
  }
}

// Process-local fallback when there's no dispatcher cache (single-tier / no
// EXEC_SID): still TTL-throttled, just not shared across the host's sessions.
let localCredit: CachedCredit | undefined;

/** Reset the process-local fallback cache. Tests only. */
export function __resetCreditCacheForTests(): void { localCredit = undefined; }

/**
 * Post-turn cache-aside: send the cached credit segment when fresh (< TTL), else
 * fetch → cache → send. Prefers the per-host dispatcher `cache` (shared across the
 * host's sessions — one fetch serves all), else the process-local fallback. Sends a
 * `status` with ONLY `credits` and NO `state` (a pure usage update — no turn-end
 * side effects). Fail-quiet. `now`/`fetch` injectable for tests.
 */
export async function refreshCopilotCredit(
  cache: ModelCacheClient | undefined,
  send: SendFn,
  appId: string | undefined,
  now: () => number = Date.now,
  fetch: (a: string | undefined) => Promise<StatusSegment | null> = fetchCopilotCredit,
): Promise<void> {
  try {
    const cached = cache
      ? ((await cache.get(CREDIT_CACHE_KEY, COPILOT_PROVIDER)).value as CachedCredit | undefined)
      : localCredit;
    if (cached && now() - cached.fetchedAt < ACCOUNT_QUOTA_TTL_MS) {
      if (cached.segment) send({ type: 'status', credits: cached.segment, accountQuotaAt: cached.fetchedAt });
      return;
    }
    const segment = await fetch(appId);
    const entry: CachedCredit = { segment, fetchedAt: now() };
    if (cache) cache.put(CREDIT_CACHE_KEY, COPILOT_PROVIDER, entry);
    else localCredit = entry;
    if (segment) send({ type: 'status', credits: segment, accountQuotaAt: entry.fetchedAt });
  } catch (err) {
    serverLog('warn', 'copilot-credit', `refresh failed: ${(err as Error)?.message ?? err}`);
  }
}
