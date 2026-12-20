import { useEffect, useState } from 'react';
import {
  METRICS_CONNECTIONS, METRICS_RANGES, METRICS_ROLES, METRICS_TITLE,
  type MetricsFilter, type MetricsSnapshot, type PerformanceMetricsApi,
} from '@shared/performance-metrics';
import { buildThemeVars, getTheme } from '../themes';
import { LifecycleStability, ResponseLatency } from './MetricsTables';
import { MemoryTrend } from './MemoryTrend';
import './performance-metrics.css';

const TABS = [
  { id: 'latency', title: 'Response Latency' },
  { id: 'lifecycle', title: 'Lifecycle & Stability' },
  { id: 'memory', title: 'Memory Trend' },
] as const;
type TabId = typeof TABS[number]['id'];
const ROLE_LABELS = { view: 'Agent View', worker: 'Worker', consultant: 'Consultant' };
const CONNECTION_LABELS = { local: 'Local', ssh: 'SSH', docker: 'Docker', wsl: 'WSL' };
const DEFAULT_FILTER: MetricsFilter = { range: '30d', connection: '', role: '', version: '' };

export function PerformanceMetrics({ api }: { api: PerformanceMetricsApi }) {
  const [tab, setTab] = useState<TabId>('latency');
  const [filter, setFilter] = useState(DEFAULT_FILTER);
  const [snapshot, setSnapshot] = useState<MetricsSnapshot>();
  const [error, setError] = useState('');
  const [resetError, setResetError] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    document.title = METRICS_TITLE;
    const theme = () => {
      void api.appearance().then(({ themeName, interfaceFontFamily, fontFamily }) => {
        const style = document.documentElement.style;
        for (const [name, value] of Object.entries(buildThemeVars(getTheme(themeName)))) style.setProperty(name, value);
        style.setProperty('--font-interface', interfaceFontFamily);
        style.setProperty('--font-mono', fontFamily);
      }).catch(console.error);
    };
    theme();
    window.addEventListener('focus', theme);
    return () => window.removeEventListener('focus', theme);
  }, [api]);

  useEffect(() => {
    if (resetting) return;
    let request = 0;
    let disposed = false;
    function refresh() {
      const current = ++request;
      void api.snapshot(filter).then(value => {
        if (disposed || current !== request) return;
        setSnapshot(value);
        setError('');
      }).catch(() => {
        if (disposed || current !== request) return;
        setSnapshot(undefined);
        setError('Could not load performance metrics.');
      });
    }
    refresh();
    const timer = setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [api, filter, resetting]);

  useEffect(() => {
    if (!confirm) return;
    const timer = setTimeout(() => setConfirm(false), 8_000);
    function cancel(event: KeyboardEvent) {
      if (event.key === 'Escape') setConfirm(false);
    }
    window.addEventListener('keydown', cancel);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', cancel);
    };
  }, [confirm]);

  function changeFilter<Key extends keyof MetricsFilter>(key: Key, value: MetricsFilter[Key]) {
    if (filter[key] === value) return;
    setSnapshot(undefined);
    setFilter(previous => ({ ...previous, [key]: value }));
  }

  async function reset() {
    setResetError(false);
    setResetting(true);
    try {
      await api.reset();
      setSnapshot(undefined);
      setFilter(previous => ({ ...previous, version: '' }));
      setConfirm(false);
    } catch {
      setResetError(true);
    } finally {
      setResetting(false);
    }
  }

  return <div className="performance-metrics">
    <header className="metrics-toolbar">
      <div className="metrics-toolbar-group">
        <div className="metrics-tabs" role="tablist" aria-label="Metrics views"
          onKeyDown={event => {
            const index = TABS.findIndex(item => item.id === tab);
            const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
            if (!offset) return;
            event.preventDefault();
            const next = TABS[(index + offset + TABS.length) % TABS.length].id;
            setTab(next);
            document.getElementById(`metrics-tab-${next}`)?.focus();
          }}>
          {TABS.map(item => <button type="button" role="tab" key={item.id} id={`metrics-tab-${item.id}`}
            aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1} aria-controls="metrics-active-panel"
            onClick={() => setTab(item.id)}>{item.title}</button>)}
        </div>
        <span className="metrics-vsep" aria-hidden="true" />
        <div className="metrics-range" role="group" aria-label="Time range">
          {METRICS_RANGES.map(range => <button type="button" key={range} aria-pressed={filter.range === range}
            onClick={() => changeFilter('range', range)}>{range}</button>)}
        </div>
      </div>
      <div className="metrics-toolbar-group" role="group" aria-label="Filters">
        {tab !== 'memory' && <>
          <select data-field-independent aria-label="Connection" value={filter.connection}
            onChange={event => changeFilter('connection', event.target.value as MetricsFilter['connection'])}>
            <option value="">Connection: All</option>
            {METRICS_CONNECTIONS.map(connection => <option key={connection} value={connection}>{CONNECTION_LABELS[connection]}</option>)}
          </select>
          <select data-field-independent aria-label="Role" value={filter.role}
            onChange={event => changeFilter('role', event.target.value as MetricsFilter['role'])}>
            <option value="">Role: All</option>
            {METRICS_ROLES.map(role => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
          </select>
        </>}
        <select data-field-independent aria-label="App Version" value={filter.version}
          onChange={event => changeFilter('version', event.target.value)}>
          <option value="">Version: All</option>
          {[...new Set([...(snapshot?.versions ?? []), ...(filter.version ? [filter.version] : [])])].map(version =>
            <option key={version} value={version}>v{version}</option>)}
        </select>
      </div>
    </header>
    <main className="metrics-workspace" role="tabpanel" id="metrics-active-panel" aria-labelledby={`metrics-tab-${tab}`}>
      {resetError && <p className="metrics-empty" role="alert">Could not reset performance metrics.</p>}
      {error && <p className="metrics-empty" role="alert">{error}</p>}
      {!snapshot && !error && <p className="metrics-empty" role="status">Loading metrics…</p>}
      {snapshot && tab === 'latency' && <ResponseLatency rows={snapshot.latencyGroups} />}
      {snapshot && tab === 'lifecycle' && <LifecycleStability rows={snapshot.lifecycleGroups} />}
      {snapshot && tab === 'memory' && <MemoryTrend samples={snapshot.memory} />}
    </main>
    <footer className="metrics-status">
      <span>metrics.sqlite · {snapshot ? `${snapshot.turnCount.toLocaleString()} turns · ` : ''}180d retention</span>
      <div className="metrics-toolbar-group">
        {confirm && <button type="button" onClick={() => setConfirm(false)} disabled={resetting}>Cancel</button>}
        <button type="button" className="metrics-reset" data-confirm={confirm} disabled={resetting}
          onClick={() => { if (confirm) void reset(); else setConfirm(true); }}>
          {confirm ? 'Confirm Reset?' : 'Reset Metrics'}
        </button>
      </div>
    </footer>
  </div>;
}
