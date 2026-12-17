import { describe, it, expect, vi, beforeEach } from 'vitest';
import { normalizeCredit, refreshCopilotCredit, fetchCopilotCredit, __resetCreditCacheForTests } from './credit';
import type { ModelCacheClient, OutgoingMessage, StatusSegment } from '../types';

const sdk = vi.hoisted(() => {
  const client = { start: vi.fn(), stop: vi.fn(), rpc: { account: { getQuota: vi.fn() } } };
  return { client, construct: vi.fn(function () { return client; }), runtime: vi.fn((options: unknown) => options) };
});
vi.mock('@microsoft/copilot-sdk', () => ({ CopilotClient: sdk.construct, RuntimeConnection: { forSpawnedStdio: sdk.runtime } }));
vi.mock('./helpers', () => ({
  resolveCopilotBinary: () => '/fixture/copilot',
  copilotEnv: (appId: string) => ({ COPILOT_HOME: `/fixture/${appId}/copilot` }),
}));

describe('quota SDK transport', () => {
  beforeEach(() => { vi.clearAllMocks(); sdk.client.start.mockResolvedValue(undefined); sdk.client.stop.mockResolvedValue([]); });

  it('uses the standalone CLI and app config-home with logged-in auth, then stops the transient client', async () => {
    sdk.client.rpc.account.getQuota.mockResolvedValue(snap());
    expect(await fetchCopilotCredit('app-one')).toEqual(normalizeCredit(snap()));
    expect(sdk.construct).toHaveBeenCalledWith({
      mode: 'coding-agent',
      runtime: { path: '/fixture/copilot', env: { COPILOT_HOME: '/fixture/app-one/copilot' } },
      github: { useLoggedInUser: true },
    });
    expect(sdk.client.start).toHaveBeenCalledOnce();
    expect(sdk.client.rpc.account.getQuota).toHaveBeenCalledWith({});
    expect(sdk.client.stop).toHaveBeenCalledOnce();
  });

  it('cleans up when quota authentication fails and returns no fabricated quota', async () => {
    sdk.client.rpc.account.getQuota.mockRejectedValue(new Error('Not authenticated'));
    expect(await fetchCopilotCredit('app-one')).toBeNull();
    expect(sdk.client.stop).toHaveBeenCalledOnce();
  });

  it('does not start a client without an app identity', async () => {
    expect(await fetchCopilotCredit(undefined)).toBeNull();
    expect(sdk.construct).not.toHaveBeenCalled();
  });
});

function fakeCache() {
  const store = new Map<string, unknown>();
  const client: ModelCacheClient = {
    get: async (key: string) => ({ hit: store.has(key), value: store.get(key) }),
    put: (key: string, _provider: string, value: unknown) => { store.set(key, value); },
  };
  return { client, store };
}

const snap = (over: Record<string, unknown> = {}) =>
  ({ quotaSnapshots: { premium_interactions: { isUnlimitedEntitlement: false, usedRequests: 10327, entitlementRequests: 23000, remainingPercentage: 55.1, ...over } } });

describe('normalizeCredit', () => {
  it('maps premium_interactions → a status segment', () => {
    // 10327/23000 = 45% used (fraction + % both used-oriented); 55% remaining → normal severity.
    expect(normalizeCredit(snap())).toEqual({
      text: 'premium: 10327/23000 (45%)', severity: 'normal', quotaDescription: 'Used / limit (percent used)',
    });
  });
  it('renders explicit unlimited entitlement', () => {
    expect(normalizeCredit(snap({ isUnlimitedEntitlement: true }))).toEqual({
      text: 'premium: ∞', severity: 'normal', quotaDescription: 'Unlimited quota',
    });
  });
  it('returns null when the snapshot / quota is missing', () => {
    expect(normalizeCredit({ quotaSnapshots: {} })).toBeNull();
    expect(normalizeCredit(undefined)).toBeNull();
  });
  it.each([
    [{ usedRequests: 80, entitlementRequests: 100, remainingPercentage: undefined }, '80/100 (80%)', 'critical'],
    [{ usedRequests: 0, entitlementRequests: 100, remainingPercentage: undefined }, '0/100 (0%)', 'normal'],
    [{ usedRequests: 100, entitlementRequests: 100, remainingPercentage: 0 }, '100/100 (100%)', 'critical'],
    [{ usedRequests: undefined, entitlementRequests: 100, remainingPercentage: 50 }, '50%', 'warning'],
    [{ usedRequests: 0, entitlementRequests: 0, remainingPercentage: 100 }, '100%', 'normal'],
    [{ usedRequests: undefined, entitlementRequests: 0, remainingPercentage: undefined }, '—', 'normal'],
  ])('formats premium fields %j', (fields, text, severity) => {
    expect(normalizeCredit(snap(fields))).toMatchObject({ text: `premium: ${text}`, severity });
  });

  it('retains the countdown to a valid premium reset', () => {
    const resetDate = new Date(Date.now() + 25 * 60_000 - 1000).toISOString();
    expect(normalizeCredit(snap({ resetDate }))).toMatchObject({
      text: 'premium: 10327/23000 (45%) ↻25m',
      resetAt: Date.parse(resetDate),
    });
  });

  it.each(['2099-12-31', '2099-12-31T17:00:00', 'invalid'])('omits an ambiguous or invalid instant (%s)', resetDate => {
    expect(normalizeCredit(snap({ resetDate }))).not.toHaveProperty('resetAt');
  });

  it('omits a reset for unlimited or past snapshots', () => {
    expect(normalizeCredit(snap({ isUnlimitedEntitlement: true, resetDate: '2099-12-31T17:00:00Z' }))).not.toHaveProperty('resetAt');
    expect(normalizeCredit(snap({ resetDate: '2000-01-01T00:00:00Z' }))).not.toHaveProperty('resetAt');
  });
});

describe('refreshCopilotCredit — cache-aside (15-min TTL)', () => {
  const seg: StatusSegment = { text: 'premium: 1/2 (50%)', severity: 'normal' };
  beforeEach(() => __resetCreditCacheForTests());

  it('cache MISS → fetch, cache, send', async () => {
    const { client, store } = fakeCache();
    const sent: OutgoingMessage[] = [];
    const fetch = vi.fn(async () => seg);
    await refreshCopilotCredit(client, (m) => sent.push(m), 'app', () => 1000, fetch);
    expect(fetch).toHaveBeenCalledOnce();
    expect(store.get('account-credit:v3')).toEqual({ segment: seg, fetchedAt: 1000 });
    expect(sent).toEqual([{ type: 'status', credits: seg, accountQuotaAt: 1000 }]);
  });

  it('fresh cache HIT (<15min) → send cached, NO fetch', async () => {
    const { client } = fakeCache();
    client.put('account-credit:v3', 'copilot', { segment: seg, fetchedAt: 1000 });
    const sent: OutgoingMessage[] = [];
    const fetch = vi.fn(async () => seg);
    await refreshCopilotCredit(client, (m) => sent.push(m), 'app', () => 1000 + 5 * 60_000, fetch);
    expect(fetch).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'status', credits: seg, accountQuotaAt: 1000 }]);
  });

  it('STALE cache (>15min) → refetch', async () => {
    const { client } = fakeCache();
    client.put('account-credit:v3', 'copilot', { segment: seg, fetchedAt: 1000 });
    const fetch = vi.fn(async () => seg);
    await refreshCopilotCredit(client, () => {}, 'app', () => 1000 + 16 * 60_000, fetch);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('null segment (unlimited) → caches the null but sends nothing', async () => {
    const { client, store } = fakeCache();
    const sent: OutgoingMessage[] = [];
    await refreshCopilotCredit(client, (m) => sent.push(m), 'app', () => 1000, async () => null);
    expect(store.get('account-credit:v3')).toEqual({ segment: null, fetchedAt: 1000 });
    expect(sent).toEqual([]);
  });

  it('is fail-quiet when the fetch throws', async () => {
    const { client } = fakeCache();
    await expect(
      refreshCopilotCredit(client, () => {}, 'app', () => 1000, async () => { throw new Error('boom'); }),
    ).resolves.toBeUndefined();
  });

  it('without a dispatcher cache uses the process-local fallback (still TTL-throttled)', async () => {
    const sent: OutgoingMessage[] = [];
    const fetch = vi.fn(async () => seg);
    await refreshCopilotCredit(undefined, (m) => sent.push(m), 'app', () => 1000, fetch);          // miss → fetch
    await refreshCopilotCredit(undefined, (m) => sent.push(m), 'app', () => 1000 + 60_000, fetch); // 1 min → hit
    expect(fetch).toHaveBeenCalledOnce();
    expect(sent).toHaveLength(2);
  });
});
