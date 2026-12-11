import { beforeEach, expect, it, vi } from 'vitest';
import {
  __resetStoreForTests,
  setConnectionHealth,
  setProcessMemorySummary,
  setTerminalInitPhase,
  setUpdateStatus,
} from './store';
import { subscribeStore } from './store-core';

beforeEach(__resetStoreForTests);

it.each([
  ['process memory', () => setProcessMemorySummary({
    summarizedAt: '2026-08-05T00:00:00.000Z',
    app: { availability: 'available', memoryKiB: 1024, excludedSources: 0 },
    connections: {},
    tabs: {},
    excludedSourceCount: 0,
  })],
  ['update status', () => setUpdateStatus({ state: 'checking' })],
  ['connection health', () => setConnectionHealth('agent', { state: 'dead' })],
  ['terminal lifecycle', () => setTerminalInitPhase('terminal', 'ready')],
] as const)('keeps %s updates outside the main store subscription', (_name, update) => {
  const listener = vi.fn();
  const unsubscribe = subscribeStore(listener);
  try {
    update();
    expect(listener).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});
