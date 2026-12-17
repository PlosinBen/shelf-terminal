import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ACCOUNT_QUOTA_FORMAT_VERSION, ACCOUNT_QUOTA_TTL_MS } from '@shared/account-quota';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import { serverLog } from '../../server-logger';
import { formatResetCountdown, type ModelCacheClient, type SendFn, type StatusSegment } from '../types';
import { quotaSegment, validQuotaFraction } from '../quota-segment';
import { antigravityEnv, antigravityRoot, resolveAntigravityBinary } from './runtime';

const run = promisify(execFile);
const CACHE_KEY = `account-quota:v${ACCOUNT_QUOTA_FORMAT_VERSION}`;
const WINDOWS = [['gemini-5h', '5h'], ['gemini-weekly', '1w']] as const;
type ReadUsage = (appId: string) => Promise<string>;
interface CachedQuota { rateLimits: StatusSegment[]; fetchedAt: number }

export async function runAntigravityUsage(binary: string, timeout = 18_000): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'shelf-agy-usage-'));
  try {
    const result = await run(binary, ['-p', '/usage', '--output-format', 'json', '--print-timeout', '15s'], {
      cwd, env: antigravityEnv(process.env), timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    });
    return result.stdout;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function normalizeUsage(output: string): StatusSegment[] {
  const response = JSON.parse(output);
  if (response?.status !== 'SUCCESS' || response.command?.name !== 'usage') return [];
  const groups: unknown = response.command.data?.groups;
  if (!Array.isArray(groups)) return [];
  const buckets = groups.flatMap(group => Array.isArray(group?.buckets) ? group.buckets : []);
  return WINDOWS.flatMap(([id, label]) => {
    const matching = buckets.filter(candidate => candidate?.id === id);
    const bucket = matching.find(candidate => validQuotaFraction(candidate.remaining_fraction)) ?? matching[0];
    if (!bucket) return [];
    const remaining = validQuotaFraction(bucket.remaining_fraction) ? bucket.remaining_fraction : undefined;
    const resetAt = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
    const reset = Number.isFinite(resetAt) && resetAt > 0 ? formatResetCountdown(resetAt) : null;
    return [quotaSegment(label, { remaining, reset, resetAt })];
  });
}

export function createAntigravityQuotaRefresh(readUsage: ReadUsage = async appId =>
  runAntigravityUsage(resolveAntigravityBinary(antigravityRoot(appId)))) {
  let local: CachedQuota | undefined;
  return async (cache: ModelCacheClient | undefined, send: SendFn, appId: string | undefined) => {
    if (!appId) return;
    try {
      let entry = cache ? (await cache.get(CACHE_KEY, ANTIGRAVITY_PROVIDER)).value as CachedQuota | undefined : local;
      if (!entry || Date.now() - entry.fetchedAt >= ACCOUNT_QUOTA_TTL_MS) {
        let rateLimits: StatusSegment[] = [];
        try {
          rateLimits = normalizeUsage(await readUsage(appId));
          if (!rateLimits.length) serverLog('warn', 'antigravity-quota', 'Usage returned no valid Gemini quota');
        } catch (error) {
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          // execFile errors can include raw CLI output and account details.
          serverLog('warn', 'antigravity-quota', failure?.killed ? 'Usage process terminated before completing' : 'Usage query failed');
        }
        entry = { rateLimits, fetchedAt: Date.now() };
        if (cache) cache.put(CACHE_KEY, ANTIGRAVITY_PROVIDER, entry);
        else local = entry;
      }
      if (entry.rateLimits.length) send({ type: 'status', rateLimits: entry.rateLimits, accountQuotaAt: entry.fetchedAt });
    } catch {
      serverLog('warn', 'antigravity-quota', 'Usage cache refresh failed');
    }
  };
}
