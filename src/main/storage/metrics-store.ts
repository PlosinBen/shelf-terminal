import { log } from '@shared/logger';
import {
  DAY_MS, METRICS_CONNECTIONS, METRICS_RANGES, METRICS_ROLES,
  type Distribution, type LifecycleMetrics, type LatencyMetrics, type MemorySample,
  type MetricsFilter, type MetricsSnapshot,
} from '@shared/performance-metrics';
import type { AgentProvider, Connection } from '@shared/types';
import { openSqlite, sqliteTransaction } from './sqlite';

export interface MetricsIdentity {
  provider: AgentProvider;
  provider_version: string;
  connection_type: Connection['type'];
  role: typeof METRICS_ROLES[number];
  app_version: string;
}

export interface TurnMetric extends MetricsIdentity {
  ts: number;
  model: string;
  effort: string;
  wake_ms: number | null;
  first_event_ms: number | null;
  first_text_ms: number | null;
  total_ms: number;
  permission_wait_ms: number;
  outcome: 'ok' | 'error' | 'aborted';
  tool_calls: number;
  input_tokens: number | null;
  output_tokens: number | null;
}

export interface LifecycleMetric extends MetricsIdentity {
  ts: number;
  event: 'cold_start' | 'wake' | 'hibernate' | 'reconnect' | 'disconnect' | 'init_error';
  duration_ms: number | null;
  outcome: 'ok' | 'error';
  error_kind: 'transport' | 'initialization' | 'auth' | null;
}

const TABLES = ['agent_turns', 'agent_lifecycle', 'memory_samples'] as const;
const IDENTITY_COLUMNS = `
  provider TEXT NOT NULL,
  provider_version TEXT NOT NULL DEFAULT '',
  connection_type TEXT NOT NULL,
  role TEXT NOT NULL,
  app_version TEXT NOT NULL
`;

const SCHEMA = `
CREATE TABLE agent_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  ${IDENTITY_COLUMNS},
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  wake_ms INTEGER,
  first_event_ms INTEGER,
  first_text_ms INTEGER,
  total_ms INTEGER NOT NULL,
  permission_wait_ms INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER,
  output_tokens INTEGER
);
CREATE INDEX idx_agent_turns_ts ON agent_turns(ts);
CREATE INDEX idx_agent_turns_group ON agent_turns(provider, model, effort, ts);
CREATE INDEX idx_agent_turns_version ON agent_turns(app_version, provider, ts);
CREATE TABLE agent_lifecycle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  ${IDENTITY_COLUMNS},
  event TEXT NOT NULL,
  duration_ms INTEGER,
  outcome TEXT NOT NULL,
  error_kind TEXT
);
CREATE INDEX idx_agent_lifecycle_ts ON agent_lifecycle(ts);
CREATE INDEX idx_agent_lifecycle_provider ON agent_lifecycle(provider, event, ts);
CREATE TABLE memory_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  app_kib INTEGER NOT NULL,
  runtime_kib INTEGER NOT NULL,
  agents_kib INTEGER NOT NULL,
  by_provider_json TEXT NOT NULL,
  provider_sessions_json TEXT NOT NULL DEFAULT '{}',
  active_tabs INTEGER NOT NULL,
  app_version TEXT NOT NULL
);
CREATE INDEX idx_memory_samples_ts ON memory_samples(ts);
`;

export function parseMetricsFilter(value: unknown): MetricsFilter {
  const filter = value as Partial<MetricsFilter> | null;
  if (!filter || !METRICS_RANGES.includes(filter.range!)
    || (filter.connection !== '' && !METRICS_CONNECTIONS.includes(filter.connection!))
    || (filter.role !== '' && !METRICS_ROLES.includes(filter.role!))
    || typeof filter.version !== 'string' || filter.version.length > 100) {
    throw new Error('Invalid metrics filter');
  }
  return filter as MetricsFilter;
}

function stats(values: Array<number | null>): Distribution | null {
  const sorted = values.filter(value => value !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  function percentile(p: number) {
    const position = (sorted.length - 1) * p;
    const lower = Math.floor(position);
    return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
  }
  return { p50: percentile(.5), p95: percentile(.95), min: sorted[0], max: sorted[sorted.length - 1] };
}

function latency(rows: TurnMetric[]): LatencyMetrics {
  const ok = rows.filter(row => row.outcome === 'ok');
  const rates = ok.filter(row => row.output_tokens !== null && row.first_text_ms !== null && row.total_ms > row.first_text_ms)
    .map(row => row.output_tokens! * 1000 / (row.total_ms - row.first_text_ms!));
  const full = ok.filter(row => row.first_event_ms !== null && row.first_text_ms !== null);
  const phases = full.map(row => {
    const wake = Math.min(row.wake_ms ?? 0, row.first_event_ms!);
    return [wake, row.first_event_ms! - wake, row.first_text_ms! - row.first_event_ms!, Math.max(0, row.total_ms - row.first_text_ms!)];
  });
  return {
    turns: rows.length,
    success: rows.length ? ok.length / rows.length : 0,
    wake: stats(ok.map(row => row.wake_ms)),
    firstEvent: stats(ok.map(row => row.first_event_ms)),
    firstText: stats(ok.map(row => row.first_text_ms)),
    total: stats(ok.map(row => row.total_ms)),
    permission: stats(rows.map(row => row.permission_wait_ms)),
    outputRate: stats(rates)?.p50 ?? null,
    phases: [0, 1, 2, 3].map(index => stats(phases.map(phase => phase[index]))?.p50 ?? 0),
  };
}

function lifecycle(rows: LifecycleMetric[]): LifecycleMetrics {
  const count = (event: LifecycleMetric['event']) => rows.filter(row => row.event === event).length;
  const timing = (event: 'cold_start' | 'wake') => stats(rows.filter(row => row.event === event && row.outcome === 'ok').map(row => row.duration_ms));
  return {
    cold: timing('cold_start'), wake: timing('wake'), hibernates: count('hibernate'),
    reconnects: count('reconnect'), disconnects: count('disconnect'), errors: count('init_error'),
  };
}

function group<T>(rows: T[], key: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const existing = groups.get(id);
    if (existing) existing.push(row);
    else groups.set(id, [row]);
  }
  return [...groups.values()];
}

export function openMetricsStore(file: string, now = Date.now()) {
  const db = openSqlite(file, [SCHEMA]);
  try {
    sqliteTransaction(db, () => {
      for (const table of TABLES) db.prepare(`DELETE FROM ${table} WHERE ts < ?`).run(now - 180 * DAY_MS);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const turn = db.prepare(`INSERT INTO agent_turns
    (ts, provider, provider_version, connection_type, role, app_version, model, effort, wake_ms, first_event_ms,
     first_text_ms, total_ms, permission_wait_ms, outcome, tool_calls, input_tokens, output_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const event = db.prepare(`INSERT INTO agent_lifecycle
    (ts, provider, provider_version, connection_type, role, app_version, event, duration_ms, outcome, error_kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const sample = db.prepare(`INSERT INTO memory_samples
    (ts, app_kib, runtime_kib, agents_kib, by_provider_json, provider_sessions_json, active_tabs, app_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

  function snapshot(filter: MetricsFilter, at = Date.now()): MetricsSnapshot {
    const since = filter.range === 'All' ? 0 : at - parseInt(filter.range, 10) * DAY_MS;
    const conditions = ['ts >= ?'];
    const params: Array<number | string> = [since];
    if (filter.version) {
      conditions.push('app_version = ?');
      params.push(filter.version);
    }
    const memory = db.prepare(`SELECT * FROM memory_samples WHERE ${conditions.join(' AND ')} ORDER BY ts`).all(...params) as unknown as MemorySample[];
    if (filter.connection) {
      conditions.push('connection_type = ?');
      params.push(filter.connection);
    }
    if (filter.role) {
      conditions.push('role = ?');
      params.push(filter.role);
    }
    const where = conditions.join(' AND ');
    const turns = db.prepare(`SELECT * FROM agent_turns WHERE ${where} ORDER BY provider, model, effort`).all(...params) as unknown as TurnMetric[];
    const events = db.prepare(`SELECT * FROM agent_lifecycle WHERE ${where} ORDER BY provider, connection_type`).all(...params) as unknown as LifecycleMetric[];
    const versions = db.prepare(TABLES.map(table => `SELECT app_version FROM ${table}`).join(' UNION ') + ' ORDER BY app_version DESC').all();
    return {
      versions: versions.map(row => String(row.app_version)),
      turnCount: Number(db.prepare('SELECT COUNT(*) AS count FROM agent_turns').get()?.count),
      latencyGroups: group(turns, row => JSON.stringify([row.provider, row.model, row.effort])).map(rows => {
        const { provider, model, effort } = rows[0];
        return { provider, model, effort, ...latency(rows) };
      }),
      lifecycleGroups: group(events, row => JSON.stringify([row.provider, row.connection_type])).map(rows => {
        const { provider, connection_type } = rows[0];
        return { provider, connection_type, ...lifecycle(rows) };
      }),
      memory,
    };
  }

  return {
    snapshot,
    turn(row: TurnMetric) {
      turn.run(row.ts, row.provider, row.provider_version, row.connection_type, row.role, row.app_version,
        row.model, row.effort, row.wake_ms, row.first_event_ms, row.first_text_ms, row.total_ms,
        row.permission_wait_ms, row.outcome, row.tool_calls, row.input_tokens, row.output_tokens);
    },
    lifecycle(row: LifecycleMetric) {
      event.run(row.ts, row.provider, row.provider_version, row.connection_type, row.role, row.app_version,
        row.event, row.duration_ms, row.outcome, row.error_kind);
    },
    memory(row: MemorySample) {
      sample.run(row.ts, row.app_kib, row.runtime_kib, row.agents_kib, row.by_provider_json, row.provider_sessions_json, row.active_tabs, row.app_version);
    },
    reset() {
      sqliteTransaction(db, () => {
        for (const table of TABLES) db.exec(`DELETE FROM ${table}`);
      });
    },
    close: () => db.close(),
  };
}

type MetricsStore = ReturnType<typeof openMetricsStore>;
let store: MetricsStore | undefined;
let generation = 0;

export function initializeMetricsStore(file: string): void {
  store = openMetricsStore(file);
}

export function closeMetricsStore(): void {
  store?.close();
  store = undefined;
  generation++;
}

export function getMetricsStore() {
  if (!store) throw new Error('Performance metrics storage is unavailable');
  return store;
}

export function resetMetrics(): void {
  getMetricsStore().reset();
  generation++;
}

export function metricsWriter() {
  const started = generation;
  return (write: (active: MetricsStore) => void) => {
    if (!store || started !== generation) return;
    try {
      write(store);
    } catch {
      log.error('metrics', 'Could not record performance metrics');
    }
  };
}
