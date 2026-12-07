import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ACCOUNT_QUOTA_TTL_MS } from '@shared/account-quota';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import type { ModelCacheClient } from '../types';
import { createAntigravityQuotaRefresh, runAntigravityUsage } from './account-quota';

const usage = (buckets: unknown[], status = 'SUCCESS', name = 'usage') => JSON.stringify({
  status, command: { name, data: { groups: [
    { buckets: [{ id: '3p-5h', remaining_fraction: 0 }] },
    null,
    { buckets },
  ] } },
});
const bucket = (id: string, remaining_fraction: unknown, reset_time?: string) => ({ id, remaining_fraction, reset_time });

afterEach(() => vi.useRealTimers());

describe('Antigravity account quota', () => {
  it('publishes only Gemini windows in display order with remaining percentages and valid resets', async () => {
    vi.setSystemTime(new Date('2026-12-02T08:00:00Z'));
    const refresh = createAntigravityQuotaRefresh(async () => usage([
      bucket('gemini-weekly', 1, '1970-01-01T00:00:00Z'),
      bucket('gemini-5h', 0.13, '2026-12-02T08:30:00Z'),
    ]));
    const send = vi.fn();
    await refresh(undefined, send, 'app');
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: 'status', accountQuotaAt: Date.now(),
      rateLimits: [
        { text: '5h: 13% ↻30m', severity: 'critical', quotaDescription: 'Percent remaining', resetAt: Date.parse('2026-12-02T08:30:00Z') },
        { text: '1w: 100%', severity: 'normal', quotaDescription: 'Percent remaining' },
      ],
    });
  });

  it('shows unknown for invalid fractions and omits invalid resets while preserving a real zero', async () => {
    const refresh = createAntigravityQuotaRefresh(async () => usage([
      bucket('gemini-5h', null), bucket('gemini-5h', '0'), bucket('gemini-5h', 1.1),
      bucket('gemini-weekly', 0, 'invalid'),
    ]));
    const send = vi.fn();
    await refresh(undefined, send, 'app');
    expect(send.mock.calls[0]?.[0].rateLimits).toEqual([
      { text: '5h: —', severity: 'normal', quotaDescription: 'Remaining quota unavailable' },
      { text: '1w: 0%', severity: 'critical', quotaDescription: 'Percent remaining' },
    ]);
  });

  it.each([usage([], 'ERROR'), usage([], 'help'), usage([]), 'invalid JSON'])('does not publish invalid quota (%s)', async output => {
    const send = vi.fn();
    await createAntigravityQuotaRefresh(async () => output)(undefined, send, 'app');
    expect(send).not.toHaveBeenCalled();
  });

  it('uses a shared cache across backend instances and keeps the original timestamp until TTL expires', async () => {
    const firstAt = Date.now();
    vi.setSystemTime(firstAt);
    const read = vi.fn(async () => usage([bucket('gemini-5h', 0.73)]));
    const send = vi.fn();
    const entries = new Map<string, unknown>();
    const cache: ModelCacheClient = {
      async get(key, provider) {
        expect(provider).toBe(ANTIGRAVITY_PROVIDER);
        expect(key).toBe('account-quota:v3');
        return { hit: entries.has(key), value: entries.get(key) };
      },
      put(key, provider, value) {
        expect(provider).toBe(ANTIGRAVITY_PROVIDER);
        entries.set(key, value);
      },
    };
    const refresh = createAntigravityQuotaRefresh(read);
    await refresh(cache, send, 'app');
    vi.setSystemTime(firstAt + ACCOUNT_QUOTA_TTL_MS - 1);
    await createAntigravityQuotaRefresh(read)(cache, send, 'app');
    expect(read).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[1]?.[0].accountQuotaAt).toBe(firstAt);
    vi.setSystemTime(firstAt + ACCOUNT_QUOTA_TTL_MS);
    await refresh(cache, send, 'app');
    expect(read).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[2]?.[0].accountQuotaAt).toBe(Date.now());
  });

  it.skipIf(process.platform === 'win32')('terminates a hanging child and throttles failure without publishing quota', async () => {
    // The fixture interpreter loops without forking, then execFile must kill it.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'shelf-quota-timeout-'));
    try {
      const binary = `${dir}/agy`;
      await writeFile(binary, '#!/bin/sh\nwhile :; do :; done\n', { mode: 0o700 });
      await expect(runAntigravityUsage(binary, 100)).rejects.toMatchObject({ killed: true, signal: 'SIGKILL' });
      const read = vi.fn(() => runAntigravityUsage(binary, 100));
      const send = vi.fn();
      const refresh = createAntigravityQuotaRefresh(read);
      await refresh(undefined, send, 'app');
      await refresh(undefined, send, 'app');
      expect(read).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
