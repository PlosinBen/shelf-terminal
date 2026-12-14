import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DAY_MS, type MetricsFilter } from '@shared/performance-metrics';
import { CLAUDE_SDK_VERSION } from '../agent/agent-runtime-versions';
import { beginTurn } from '../agent/performance-metrics';
import { closeMetricsStore, getMetricsStore, initializeMetricsStore, openMetricsStore, resetMetrics, type TurnMetric } from './metrics-store';

const all: MetricsFilter = { range: 'All', connection: '', role: '', version: '' };
const now = Date.now();
const identity = {
  provider: 'claude', provider_version: CLAUDE_SDK_VERSION, connection_type: 'local',
  role: 'view', app_version: '3.0.1',
} as const;

function turn(ts: number, overrides: Partial<TurnMetric> = {}): TurnMetric {
  return {
    ...identity, ts, model: 'claude-sonnet', effort: 'medium', wake_ms: null,
    first_event_ms: 20, first_text_ms: 50, total_ms: 100, permission_wait_ms: 0,
    outcome: 'ok', tool_calls: 1, input_tokens: 400, output_tokens: 20, ...overrides,
  };
}

function memory(ts: number) {
  return {
    ts, app_kib: 100, runtime_kib: 200, agents_kib: 300, active_tabs: 1,
    by_provider_json: '{"claude":300}', provider_sessions_json: '{"claude":{"count":1,"peak":300}}', app_version: identity.app_version,
  };
}

describe('metrics SQLite store', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'shelf-metrics-'));
    file = join(dir, 'metrics.sqlite');
    initializeMetricsStore(file);
  });
  afterEach(() => {
    closeMetricsStore();
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens in WAL mode, keeps the requested indexes, and prunes all three tables at startup', () => {
    const store = getMetricsStore();
    const expired = now - 180 * DAY_MS - 1;
    const boundary = expired + 1;
    for (const ts of [expired, boundary]) {
      store.turn(turn(ts));
      store.lifecycle({ ...identity, ts, event: 'hibernate', duration_ms: 1, outcome: 'ok', error_kind: null });
      store.memory(memory(ts));
    }
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
      expect(db.prepare('PRAGMA index_info(idx_agent_turns_group)').all().map(row => row.name))
        .toEqual(['provider', 'model', 'effort', 'ts']);
      expect(db.prepare('PRAGMA index_info(idx_agent_turns_version)').all().map(row => row.name))
        .toEqual(['app_version', 'provider', 'ts']);
    } finally {
      db.close();
    }
    closeMetricsStore();
    const reopened = openMetricsStore(file, now);
    try {
      const snapshot = reopened.snapshot(all, now);
      expect(snapshot.turnCount).toBe(1);
      expect(snapshot.lifecycleGroups[0].hibernates).toBe(1);
      expect(snapshot.memory.map(sample => sample.ts)).toEqual([boundary]);
    } finally {
      reopened.close();
    }
  });

  it('groups by effort, filters each dimension, and interpolates percentiles from completed turns', () => {
    const store = getMetricsStore();
    store.turn(turn(now, { total_ms: 100 }));
    store.turn(turn(now, { total_ms: 300 }));
    store.turn(turn(now, { outcome: 'error', total_ms: 20 }));
    store.turn(turn(now, { effort: 'high' }));
    store.turn(turn(now - 10 * DAY_MS, { connection_type: 'ssh', app_version: '3.0.0', role: 'worker' }));
    store.turn(turn(now, { connection_type: 'ssh', app_version: '3.0.1', role: 'consultant' }));
    const groups = store.snapshot({ ...all, range: '7d', connection: 'local', role: 'view', version: '3.0.1' }, now).latencyGroups;
    expect(groups).toHaveLength(2);
    expect(groups.find(group => group.effort === 'medium')).toMatchObject({
      turns: 3, success: 2 / 3, total: { min: 100, p50: 200, p95: 290, max: 300 },
      wake: null, phases: [0, 20, 30, 150],
    });
    expect(store.snapshot({ ...all, connection: 'ssh', role: 'worker', version: '3.0.0' }, now).latencyGroups[0].turns).toBe(1);
  });

  it('deduplicates tool cards and overlapping permission waits, retaining only coarse data', () => {
    let clock = 0;
    const metric = beginTurn(identity, { model: '/private/project', effort: 'high', wakeMs: 10 }, () => clock);
    clock = 20;
    metric.event({ type: 'stream', payload: { type: 'thinking', msgId: 'a', content: 'private reasoning' } });
    clock = 40;
    const first = metric.permission();
    clock = 60;
    const second = metric.permission();
    clock = 90;
    first();
    clock = 110;
    second();
    clock = 150;
    metric.event({ type: 'stream', payload: { type: 'text', msgId: 'b', content: 'private reply' } });
    const tool = { type: 'message', payload: { type: 'fold_code', msgId: 'id', label: 'private tool details' } } as const;
    metric.event(tool);
    metric.event(tool);
    metric.event({ type: 'status', payload: { inputTokens: 300, outputTokens: 45 } });
    clock = 250;
    metric.finish();
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db.prepare('SELECT * FROM agent_turns').get();
      expect(row).toMatchObject({
        provider_version: CLAUDE_SDK_VERSION, model: '', effort: 'high', wake_ms: 10, first_event_ms: 30,
        first_text_ms: 90, total_ms: 190, permission_wait_ms: 70, tool_calls: 1, input_tokens: 300, output_tokens: 45,
      });
      expect(JSON.stringify(row)).not.toMatch(/private|tool details/);
    } finally {
      db.close();
    }
  });

  it('resets all tables and discards turns already running at reset', () => {
    const store = getMetricsStore();
    const running = beginTurn(identity);
    store.turn(turn(now));
    store.lifecycle({ ...identity, ts: now, event: 'cold_start', duration_ms: 10, outcome: 'ok', error_kind: null });
    store.memory(memory(now));
    resetMetrics();
    running.finish();
    expect(store.snapshot(all)).toEqual({ versions: [], turnCount: 0, latencyGroups: [], lifecycleGroups: [], memory: [] });
  });
});
