import { Fragment, useState, type ReactNode } from 'react';
import { providerLabel } from '@shared/agent-providers';
import type { Distribution, MetricsSnapshot } from '@shared/performance-metrics';

export function formatMs(value: number | null | undefined): string {
  if (value == null) return '—';
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(value < 10_000 ? 2 : 1)}s`;
}

interface Column<Row> {
  title: string;
  percentile?: string;
  value(row: Row): number | null;
  p95?(row: Row): number | undefined;
  format?(value: number | null): string;
  direction?: 'higher' | 'lower';
}

function getExtremes<Row>(rows: Row[], column: Column<Row>) {
  let low = Infinity;
  let high = -Infinity;
  for (const row of rows) {
    const value = column.value(row);
    if (value === null) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (!column.direction || low >= high) return {};
  return column.direction === 'higher' ? { best: high, worst: low } : { best: low, worst: high };
}

function MetricsTable<Row>({ labels, columns, rows, rowKey, leading, empty, details }: {
  labels: string[];
  columns: Column<Row>[];
  rows: Row[];
  rowKey(row: Row): string;
  leading(row: Row, expanded: boolean): ReactNode[];
  empty: string;
  details?(row: Row): ReactNode;
}) {
  const [expandedKey, setExpandedKey] = useState<string>();
  const extremes = columns.map(column => getExtremes(rows, column));
  const colSpan = labels.length + columns.length;

  return <table className="metrics-table">
    <thead><tr>
      {labels.map(label => <th key={label} scope="col">{label}</th>)}
      {columns.map(column => <th key={column.title} className="metrics-num" scope="col">
        {column.title} {column.percentile && <span className="metrics-secondary">{column.percentile}</span>}
      </th>)}
    </tr></thead>
    <tbody>
      {!rows.length && <tr><td colSpan={colSpan} className="metrics-empty">{empty}</td></tr>}
      {rows.map(row => {
        const key = rowKey(row);
        const expanded = expandedKey === key;
        const toggle = () => setExpandedKey(expanded ? undefined : key);
        return <Fragment key={key}>
          <tr className={`metrics-data-row${expanded ? ' metrics-expanded' : ''}${details ? ' metrics-inspectable' : ''}`}
            onClick={details ? toggle : undefined}>
            {leading(row, expanded).map((content, index) => <td key={labels[index]}>
              {index === 0 && details ? <button type="button" className="metrics-row-toggle" aria-expanded={expanded}
                onClick={event => { event.stopPropagation(); toggle(); }}>{content}</button> : content}
            </td>)}
            {columns.map((column, index) => {
              const value = column.value(row);
              const { best, worst } = extremes[index];
              const tone = value === best ? 'col-best' : value === worst ? 'col-worst' : undefined;
              const p95 = column.p95?.(row);
              return <td key={column.title} className="metrics-num">
                <span className={tone} title={tone === 'col-best' ? 'Best in column' : tone === 'col-worst' ? 'Worst in column' : undefined}>
                  {column.format ? column.format(value) : value?.toLocaleString() ?? '—'}
                </span>
                {p95 !== undefined && <span className="metrics-secondary"> / {formatMs(p95)}</span>}
              </td>;
            })}
          </tr>
          {expanded && details && <tr className="metrics-detail"><td colSpan={colSpan}>{details(row)}</td></tr>}
        </Fragment>;
      })}
    </tbody>
  </table>;
}

function timing<Row>(title: string, distribution: (row: Row) => Distribution | null, pair = false): Column<Row> {
  return {
    title, percentile: pair ? 'P50 / P95' : 'P50',
    value: row => distribution(row)?.p50 ?? null,
    p95: pair ? row => distribution(row)?.p95 : undefined,
    format: formatMs, direction: 'lower',
  };
}

const latencyColumns: Column<MetricsSnapshot['latencyGroups'][number]>[] = [
  { title: 'Turns', value: row => row.turns },
  timing('First Event', row => row.firstEvent, true),
  timing('TTFT', row => row.firstText, true),
  timing('Wake', row => row.wake),
  timing('Total', row => row.total),
  { title: 'Tok/s', value: row => row.outputRate, format: value => value === null ? '—' : String(Math.round(value)), direction: 'higher' },
  { title: 'Success', value: row => row.success, format: value => `${((value ?? 0) * 100).toFixed(1)}%`, direction: 'higher' },
];

const phaseLabels = ['Wake', 'First Event', 'Thinking / Tools', 'Streaming'];

function LatencyDetails({ row }: { row: MetricsSnapshot['latencyGroups'][number] }) {
  const distributions: [string, Distribution | null][] = [
    ['First Event', row.firstEvent], ['TTFT (First Text)', row.firstText],
    ['Wake / Cold Start', row.wake], ['Turn Total', row.total],
  ];
  const phases = phaseLabels.map((label, index) => ({ label, value: row.phases[index], className: `metrics-phase-${index + 1}` }));
  return <>
    <div className="metrics-detail-head">
      <span>{providerLabel(row.provider)} {row.model || 'Default model'} ({row.effort || 'default'})</span>
      <span>Permission wait excluded · {formatMs(row.permission?.p50)} P50</span>
    </div>
    <div className="metrics-phase-bar" aria-hidden="true">{phases.filter(phase => phase.value > 0).map(phase =>
      <span key={phase.label} className={phase.className} style={{ flexGrow: phase.value }} />)}</div>
    <div className="metrics-phase-legend">{phases.map(phase => <span key={phase.label}>
      <i className={phase.className} />{phase.label} {formatMs(row.phases.some(Boolean) ? phase.value : null)}
    </span>)}</div>
    <div className="metrics-stat-grid" aria-label="Latency distribution">
      {(['p50', 'p95', 'min', 'max'] as const).map(stat => <section key={stat} className="metrics-stat-card">
        <h2>{stat === 'min' ? 'Min' : stat === 'max' ? 'Max' : stat.toUpperCase()}</h2>
        <dl>{distributions.map(([label, distribution]) => <div key={label}>
          <dt>{label}</dt><dd>{formatMs(distribution?.[stat])}</dd>
        </div>)}</dl>
      </section>)}
    </div>
  </>;
}

export function ResponseLatency({ rows }: { rows: MetricsSnapshot['latencyGroups'] }) {
  return <MetricsTable labels={['Provider / Model', 'Effort']} columns={latencyColumns} rows={rows}
    rowKey={row => JSON.stringify([row.provider, row.model, row.effort])}
    leading={(row, expanded) => [
      <><span className="metrics-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <span className="metrics-provider">{providerLabel(row.provider)}</span> <span className="metrics-mono">{row.model || 'Default model'}</span></>,
      <span className="metrics-mono metrics-secondary">{row.effort || 'default'}</span>,
    ]}
    details={row => <LatencyDetails row={row} />}
    empty="No turns match the current filters." />;
}

const lifecycleColumns: Column<MetricsSnapshot['lifecycleGroups'][number]>[] = [
  timing('Cold Start', row => row.cold, true),
  timing('Wake', row => row.wake, true),
  { title: 'Hibernates', value: row => row.hibernates, direction: 'higher' },
  { title: 'Reconnects', value: row => row.reconnects, direction: 'lower' },
  { title: 'Disconnects', value: row => row.disconnects, direction: 'lower' },
  { title: 'Init Errors', value: row => row.errors, direction: 'lower' },
];

export function LifecycleStability({ rows }: { rows: MetricsSnapshot['lifecycleGroups'] }) {
  return <MetricsTable labels={['Provider', 'Connection']} columns={lifecycleColumns} rows={rows}
    rowKey={row => `${row.provider}:${row.connection_type}`}
    leading={row => [providerLabel(row.provider), <span className="metrics-mono metrics-secondary">{row.connection_type}</span>]}
    empty="No lifecycle events match the current filters." />;
}
