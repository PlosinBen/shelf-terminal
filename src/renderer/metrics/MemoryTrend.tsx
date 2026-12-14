import type { AgentProvider } from '@shared/types';
import { useCallback, useMemo, useState } from 'react';
import { isAgentProvider, providerLabel } from '@shared/agent-providers';
import type { MemorySample } from '@shared/performance-metrics';

const SERIES = [
  { key: 'agents_kib', name: 'Agents', color: 'var(--metrics-agents)' },
  { key: 'app_kib', name: 'App', color: 'var(--metrics-app)' },
  { key: 'runtime_kib', name: 'Runtime', color: 'var(--metrics-runtime)' },
] as const;
const WIDTH = 1000;
const HEIGHT = 210;
const LEFT = 45;
const RIGHT = WIDTH - 18;
const TOP = 10;
const BOTTOM = HEIGHT - 25;
const toMiB = (kib: number) => Math.round(kib / 1024).toLocaleString();

function summaries(samples: MemorySample[]) {
  const series = SERIES.map(item => {
    let total = 0;
    let peak = 0;
    for (const sample of samples) {
      total += sample[item.key];
      peak = Math.max(peak, sample[item.key]);
    }
    return { ...item, avg: total / samples.length, peak };
  });
  const providers = new Map<AgentProvider, { sum: number; peak: number; sessions: number }>();
  for (const sample of samples) {
    const byProvider = JSON.parse(sample.by_provider_json) as Record<string, number>;
    const sessions = JSON.parse(sample.provider_sessions_json) as Record<string, { count: number; peak: number }>;
    for (const [provider, kib] of Object.entries(byProvider)) {
      if (!isAgentProvider(provider) || !sessions[provider]) continue;
      const current = providers.get(provider) ?? { sum: 0, peak: 0, sessions: 0 };
      current.sum += kib;
      current.peak = Math.max(current.peak, sessions[provider].peak);
      current.sessions += sessions[provider].count;
      providers.set(provider, current);
    }
  }
  return { series, providers: [...providers].sort(([a], [b]) => a.localeCompare(b)) };
}

function dateLabel(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function MemoryTrend({ samples }: { samples: MemorySample[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const { series, providers } = useMemo(() => summaries(samples), [samples]);
  const first = samples[0]?.ts ?? 0;
  const last = samples.at(-1)?.ts ?? first;
  const max = Math.max(50, Math.ceil(Math.max(...series.map(item => item.peak)) / 1024 / 50) * 50);
  const x = useCallback((ts: number) => last === first ? (LEFT + RIGHT) / 2 : LEFT + (ts - first) / (last - first) * (RIGHT - LEFT), [first, last]);
  const y = useCallback((kib: number) => BOTTOM - kib / (max * 1024) * (BOTTOM - TOP), [max]);
  const hovered = hover === null ? undefined : samples[hover];
  const paths = useMemo(() => SERIES.map(item => samples.map((sample, index) =>
    `${index ? 'L' : 'M'}${x(sample.ts).toFixed(1)},${y(sample[item.key]).toFixed(1)}`).join(' ')),
    [samples, x, y]);

  function showSample(relative: number) {
    const target = first + (last - first) * Math.max(0, Math.min(1, relative));
    let low = 0;
    let high = samples.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (samples[middle].ts < target) low = middle + 1;
      else high = middle;
    }
    setHover(low > 0 && target - samples[low - 1].ts <= samples[low].ts - target ? low - 1 : low);
  }

  if (!samples.length) return <p className="metrics-empty">No memory samples match the current filters.</p>;

  return <>
    <div className="metrics-section-bar">
      <span><strong>Process Memory (MiB)</strong> · 5-min samples</span>
      <div className="metrics-memory-readout">{series.map(item => <span key={item.key} style={{ color: item.color }}>
        {item.name} avg {toMiB(item.avg)} · peak {toMiB(item.peak)}
      </span>)}</div>
    </div>
    <div className="metrics-chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label="Process memory over time"
        onPointerLeave={() => setHover(null)}
        onPointerMove={event => {
          const { left, width } = event.currentTarget.getBoundingClientRect();
          const coordinate = (event.clientX - left) / width * WIDTH;
          showSample((coordinate - LEFT) / (RIGHT - LEFT));
        }}>
        {[0, 1, 2, 3, 4].map(tick => {
          const value = max * tick / 4;
          return <g key={tick}>
            <line x1={LEFT} x2={RIGHT} y1={y(value * 1024)} y2={y(value * 1024)} className="metrics-grid-line" />
            <text x={LEFT - 8} y={y(value * 1024) + 3} textAnchor="end">{Math.round(value)}</text>
          </g>;
        })}
        {(first === last ? [first] : [first, first + (last - first) / 2, last]).map((ts, index) =>
          <text key={ts} x={x(ts)} y={HEIGHT - 7} textAnchor={first === last || index === 1 ? 'middle' : index === 0 ? 'start' : 'end'}>{dateLabel(ts)}</text>)}
        {series.map((item, index) => first === last
          ? <circle key={item.key} cx={x(first)} cy={y(samples[0][item.key])} r={3} fill={item.color} />
          : <path key={item.key} d={paths[index]} fill="none" stroke={item.color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />)}
        {hovered && <line x1={x(hovered.ts)} x2={x(hovered.ts)} y1={TOP} y2={BOTTOM} className="metrics-crosshair" />}
      </svg>
      {hovered && <div className="metrics-chart-tooltip" role="tooltip" style={{ left: `${Math.min(76, x(hovered.ts) / 10 + 2)}%` }}>
        <strong>{new Date(hovered.ts).toLocaleString()}</strong>
        {series.map(item => <span key={item.key} style={{ color: item.color }}>{item.name} {toMiB(hovered[item.key])} MiB</span>)}
        <span>Active sessions {hovered.active_tabs}</span>
      </div>}
    </div>
    <table className="metrics-table">
      <thead><tr><th scope="col">Provider</th><th scope="col" className="metrics-num">Avg / Session</th>
        <th scope="col" className="metrics-num">Peak / Session</th><th scope="col" className="metrics-num">Avg Active Sessions</th></tr></thead>
      <tbody>
        {providers.map(([provider, stats]) => <tr key={provider} className="metrics-data-row">
          <td>{providerLabel(provider)}</td><td className="metrics-num">{toMiB(stats.sum / stats.sessions)} MiB</td>
          <td className="metrics-num">{toMiB(stats.peak)} MiB</td>
          <td className="metrics-num">{(stats.sessions / samples.length).toFixed(1)}</td>
        </tr>)}
        {!providers.length && <tr><td colSpan={4} className="metrics-empty">No active provider sessions were sampled.</td></tr>}
      </tbody>
    </table>
  </>;
}
