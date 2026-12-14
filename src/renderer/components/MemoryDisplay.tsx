import { workspaceControl } from '../utils/workspace-controls';
import { METRICS_TITLE } from '@shared/performance-metrics';
import React from 'react';
import { MEMORY_AVAILABILITY, type MemoryRollup } from '@shared/process-memory';
import { useProcessMemorySummary } from '../store-process-memory';

const KIB_PER_MIB = 1024;
const KIB_PER_GIB = 1024 * KIB_PER_MIB;

export function formatMemoryKiB(rollup: MemoryRollup | null | undefined): string {
  if (rollup?.availability !== MEMORY_AVAILABILITY.AVAILABLE || rollup.memoryKiB === undefined) {
    return '—';
  }
  if (rollup.memoryKiB < KIB_PER_GIB) {
    return `${Math.round(rollup.memoryKiB / KIB_PER_MIB)} MiB`;
  }
  return `${(rollup.memoryKiB / KIB_PER_GIB).toFixed(1)} GiB`;
}

export function FooterMemory({
  selectedConnectionScopeKey,
}: {
  selectedConnectionScopeKey?: string;
}) {
  const summary = useProcessMemorySummary();
  const connection = selectedConnectionScopeKey
    ? summary?.connections[selectedConnectionScopeKey]
    : undefined;
  const app = `App ${formatMemoryKiB(summary?.app)}`;
  const runtime = `Runtime ${formatMemoryKiB(connection?.runtime)}`;
  const agents = `Agents(${connection?.agentCount ?? 0}) ${formatMemoryKiB(connection?.agents)}`;

  return (
    <button type="button" className="bottom-bar-memory" {...workspaceControl} tabIndex={-1}
      onMouseDown={event => event.preventDefault()} aria-label={`Open ${METRICS_TITLE}`}
      title={`${METRICS_TITLE} · ${app} | ${runtime} | ${agents}`}
      onClick={() => { void window.shelfApi.openPerformanceMetrics().catch(console.error); }}>
      <span className="bottom-bar-memory-app">{app}</span>
      <span className="bottom-bar-memory-separator">|</span>
      <span className="bottom-bar-memory-runtime">{runtime}</span>
      <span className="bottom-bar-memory-separator">|</span>
      <span className="bottom-bar-memory-agents">{agents}</span>
    </button>
  );
}

export function AgentMemory({ tabId }: { tabId: string }) {
  const rollup = useProcessMemorySummary()?.tabs[tabId];
  return <span className="agent-status-seg agent-status-memory">Memory {formatMemoryKiB(rollup)}</span>;
}
