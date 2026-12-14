import type { AgentProvider, Connection } from './types';

export const METRICS_WINDOW = 'performance-metrics';
export const METRICS_TITLE = 'Performance Metrics';
export const METRICS_RANGES = ['7d', '30d', '90d', 'All'] as const;
export const METRICS_CONNECTIONS = ['local', 'ssh', 'docker', 'wsl'] as const;
export const METRICS_ROLES = ['view', 'worker', 'consultant'] as const;
export const DAY_MS = 86_400_000;
export const MEMORY_METRICS_INTERVAL_MS = 300_000;

export interface MetricsFilter {
  range: typeof METRICS_RANGES[number];
  connection: Connection['type'] | '';
  role: typeof METRICS_ROLES[number] | '';
  version: string;
}

export interface Distribution {
  p50: number;
  p95: number;
  min: number;
  max: number;
}

export interface LatencyMetrics {
  turns: number;
  success: number;
  wake: Distribution | null;
  firstEvent: Distribution | null;
  firstText: Distribution | null;
  total: Distribution | null;
  permission: Distribution | null;
  outputRate: number | null;
  phases: number[];
}

export interface LifecycleMetrics {
  cold: Distribution | null;
  wake: Distribution | null;
  hibernates: number;
  reconnects: number;
  disconnects: number;
  errors: number;
}

export interface MemorySample {
  ts: number;
  app_kib: number;
  runtime_kib: number;
  agents_kib: number;
  by_provider_json: string;
  provider_sessions_json: string;
  active_tabs: number;
  app_version: string;
}

export interface MetricsSnapshot {
  versions: string[];
  turnCount: number;
  latencyGroups: Array<LatencyMetrics & { provider: AgentProvider; model: string; effort: string }>;
  lifecycleGroups: Array<LifecycleMetrics & { provider: AgentProvider; connection_type: Connection['type'] }>;
  memory: MemorySample[];
}

export const METRICS_PRELOAD_ARGUMENT = '--shelf-performance-metrics';

export interface PerformanceMetricsApi {
  snapshot(filter: MetricsFilter): Promise<MetricsSnapshot>;
  reset(): Promise<void>;
  appearance(): Promise<{ themeName: string; interfaceFontFamily: string; fontFamily: string }>;
}

// Observation metadata. Display delivery remains session-scoped.
export const METRICS_EXECUTION_ID = 'metricsExecutionId';
export const METRICS_EXECUTION_ABORTED = 'metricsExecutionAborted';
