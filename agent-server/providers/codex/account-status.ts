import { CODEX_PROVIDER } from '@shared/agent-providers';
import { ACCOUNT_QUOTA_FORMAT_VERSION, ACCOUNT_QUOTA_TTL_MS } from '@shared/account-quota';
import { codexEnv } from '../codex-shared/runtime';
import { spawnCodexAppServerRpc, type LoginRpc } from '../codex-shared/app-server-login';
import { serverLog } from '../../server-logger';
import type { ModelCacheClient, SendFn, StatusSegment } from '../types';
import { formatResetCountdown } from '../types';
import { quotaSegment, validQuotaFraction } from '../quota-segment';

const ACCOUNT_STATUS_CACHE_KEY = `account-status:v${ACCOUNT_QUOTA_FORMAT_VERSION}`;
export const CODEX_RATE_LIMITS_READ = 'account/rateLimits/read';
export const CODEX_RATE_LIMITS_UPDATED = 'account/rateLimits/updated';

interface CachedAccountStatus {
  segments: CodexAccountStatusSegments | null;
  fetchedAt: number;
}

export interface CodexAccountStatusSegments {
  rateLimits: StatusSegment[];
  usage: StatusSegment | null;
}

export interface CodexAccountSnapshot {
  account: unknown;
  rateLimits: unknown;
  usage: unknown;
}

export type CodexAccountRpcFactory = (env: NodeJS.ProcessEnv) => { rpc: LoginRpc };

export async function fetchCodexAccountStatus(
  appId: string | undefined,
  spawnRpc: CodexAccountRpcFactory = (env) => spawnCodexAppServerRpc(env),
): Promise<CodexAccountSnapshot | null> {
  if (!appId) return null;
  const { rpc } = spawnRpc(codexEnv(appId));
  try {
    await rpc.request('initialize', {
      capabilities: null,
      clientInfo: { name: 'shelf', version: '0.0.0', title: 'Shelf' },
    });
    const [account, rateLimits, usage] = await Promise.all([
      rpc.request('account/read', { refreshToken: false }),
      rpc.request(CODEX_RATE_LIMITS_READ),
      rpc.request('account/usage/read'),
    ]);
    return { account, rateLimits, usage };
  } finally {
    rpc.close();
  }
}

export function normalizeCodexAccountStatus(
  snapshot: CodexAccountSnapshot | null,
  now: () => number = Date.now,
): CodexAccountStatusSegments | null {
  if (!snapshot) return null;
  const rateLimits = normalizeCodexRateLimits(snapshot.rateLimits, now());
  // `account/usage/read` is account-level token activity, not session context
  // pressure. Keep it out of the status bar to avoid confusing it with `ctx%`.
  const usage = null;
  if (rateLimits.length === 0 && !usage) return null;
  return { rateLimits, usage };
}

export async function refreshCodexAccountStatus(
  cache: ModelCacheClient | undefined,
  send: SendFn,
  appId: string | undefined,
  now: () => number = Date.now,
  fetch: (appId: string | undefined) => Promise<CodexAccountStatusSegments | null> = async (a) => normalizeCodexAccountStatus(await fetchCodexAccountStatus(a), now),
): Promise<void> {
  try {
    const cached = cache
      ? ((await cache.get(ACCOUNT_STATUS_CACHE_KEY, CODEX_PROVIDER)).value as CachedAccountStatus | undefined)
      : localAccountStatus;
    if (cached && now() - cached.fetchedAt < ACCOUNT_QUOTA_TTL_MS) {
      emitCodexAccountStatus(send, cached);
      return;
    }
    const fetchedAt = now();
    const segments = await fetch(appId);
    const entry: CachedAccountStatus = { segments, fetchedAt };
    if (cache) cache.put(ACCOUNT_STATUS_CACHE_KEY, CODEX_PROVIDER, entry);
    else localAccountStatus = entry;
    emitCodexAccountStatus(send, entry);
  } catch (err) {
    serverLog('warn', 'codex-account', `refresh failed: ${redactCodexAccountText((err as Error)?.message ?? String(err))}`);
  }
}

let localAccountStatus: CachedAccountStatus | undefined;

export function __resetCodexAccountStatusCacheForTests(): void {
  localAccountStatus = undefined;
}

function emitCodexAccountStatus(send: SendFn, { segments, fetchedAt }: CachedAccountStatus): void {
  if (!segments) return;
  const payload: Parameters<SendFn>[0] = {
    type: 'status',
    accountQuotaAt: fetchedAt,
    ...(segments.rateLimits.length > 0 ? { rateLimits: segments.rateLimits } : {}),
    ...(segments.usage ? { credits: segments.usage } : {}),
  };
  if (segments.rateLimits.length > 0 || segments.usage) send(payload);
}

export function normalizeCodexRateLimits(raw: unknown, now = Date.now()): StatusSegment[] {
  const container = asRecord(raw);
  if (!container) return [];
  const byId = asRecord(container.rateLimitsByLimitId ?? container.rate_limits_by_limit_id);
  const single = asRecord(container.rateLimits ?? container.rate_limits);
  const ordinaryUsageBlocked = (container.ordinaryUsageAllowed ?? container.ordinary_usage_allowed) === false;
  const normalizeBucket = ([id, bucket]: [string, unknown]) =>
    normalizeRateLimitBucket(id, bucket, now, id === 'codex' && ordinaryUsageBlocked);
  if (byId && Object.keys(byId).length) {
    return Object.entries(byId).flatMap(normalizeBucket);
  }
  if (!single) return [];
  const id = single.limitId ?? single.limit_id;
  if (typeof id === 'string' || isRateLimitBucket(single)) {
    return normalizeBucket([typeof id === 'string' ? id : 'codex', single]);
  }
  return Object.entries(single).flatMap(normalizeBucket);
}

function isRateLimitBucket(bucket: Record<string, unknown>): boolean {
  return ['primary', 'secondary', 'usedPercent', 'used_percent', 'resetsAt', 'resets_at',
    'rateLimitReachedType', 'rate_limit_reached_type', 'spendControlReached', 'spend_control_reached']
    .some(key => Object.hasOwn(bucket, key));
}

function normalizeRateLimitBucket(id: string, raw: unknown, now: number, ordinaryUsageBlocked: boolean): StatusSegment[] {
  const bucket = asRecord(raw);
  if (!bucket || !isRateLimitBucket(bucket)) return [];
  const name = bucket.limitName ?? bucket.limit_name;
  const label = safeLabel(typeof name === 'string' && name.trim() ? name : id);
  const reached = bucket.rateLimitReachedType ?? bucket.rate_limit_reached_type;
  const limited = ordinaryUsageBlocked || (typeof reached === 'string' && reached.length > 0)
    || (bucket.spendControlReached ?? bucket.spend_control_reached) === true;
  const primary = asRecord(bucket.primary);
  const secondary = asRecord(bucket.secondary);
  const windows = [
    { window: primary ?? (secondary ? null : bucket), fallback: id === 'codex' ? '7d' : '' },
    { window: secondary, fallback: 'secondary' },
  ];
  return windows.flatMap(({ window, fallback }) => {
    if (!window) return [];
    const used = (numberValue(window.usedPercent ?? window.used_percent) ?? NaN) / 100;
    const minutes = numberValue(window.windowDurationMins ?? window.window_duration_mins);
    const duration = minutes && minutes > 0 ? windowLabel(minutes) : fallback;
    const windowName = id === 'codex' ? duration : [label, duration].filter(Boolean).join(' ');
    const resetAt = epochMs(window.resetsAt ?? window.resets_at);
    return [quotaSegment(windowName, {
      remaining: validQuotaFraction(used) ? 1 - used : undefined,
      reset: resetAt === null ? null : formatResetCountdown(resetAt, now),
      resetAt,
      status: limited ? 'critical' : undefined,
    }, now)];
  });
}

function windowLabel(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function epochMs(value: unknown): number | null {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const n = numberValue(value);
  if (n == null) return null;
  return n > 10_000_000_000 ? n : n * 1000;
}

function numberValue(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function safeLabel(value: string): string {
  return redactCodexAccountText(value).replace(/[^\w .:-]/g, '').slice(0, 48) || 'quota';
}

export function redactCodexAccountText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<redacted-email>')
    .replace(/\b(?:access|refresh|id)_token["'=:\s]+[A-Za-z0-9._~+/=-]+/gi, '<redacted-token>')
    .replace(/\b(?:account|org|organization|user|workspace)[_-]?id["'=:\s]+[A-Za-z0-9._:-]+/gi, '<redacted-id>');
}
