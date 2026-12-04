import { recoverySelection } from '@shared/agent-init-recovery';
import { AGENT_STOP_RECOVERY_PHASE } from '@shared/types';
import { emitAgent } from '../../events';
import React from 'react';
import { useAgentTab } from '../../agentTabStore';
import { useStore } from '../../store';
import { isAutomaticStopRecovery } from '../../agent-connection-recovery';
import { initPhaseLabel } from './init-phase';

interface Props {
  tabId: string;
  onRetry: () => void;
}

export function ConnectionOverlay({ tabId, onRetry }: Props) {
  const tab = useAgentTab(tabId);
  const { connectionHealth } = useStore();
  const initStatus = tab?.initStatus ?? 'starting';
  const starting = initStatus === 'starting';
  const dead = connectionHealth[tabId]?.state === 'dead';
  const automaticStopRecovery = isAutomaticStopRecovery(tab);
  const recovery = recoverySelection(tab?.initRecovery);
  const retryDefault = recovery && (
    <button className="conn-btn conn-btn-next" onClick={() => emitAgent('agent:recoverPref', { tabId })}>
      Retry with default {recovery.label}
    </button>
  );

  if (automaticStopRecovery && !dead) return null;
  if (tab?.recoveringConnection && starting && !automaticStopRecovery) {
    return (
      <div className="agent-loading" role="status">
        <span className="agent-loading-spinner" aria-hidden="true" />
        <span className="agent-loading-text">Reconnecting…</span>
      </div>
    );
  }
  if (tab?.recoveringConnection || (initStatus === 'ready' && dead)) {
    return (
      <div className="agent-connection-banner" role="alert">
        <strong>{!dead && tab?.initPhase === AGENT_STOP_RECOVERY_PHASE ? 'Could not restore agent connection' : 'Connection lost'}</strong>
        {tab?.initError && <span>{tab.initError}</span>}
        <button className="conn-btn conn-btn-next" onClick={onRetry}>Reconnect</button>
        {retryDefault}
      </div>
    );
  }
  if (initStatus === 'ready') return null;

  return (
    <div className="agent-conn-overlay" role={starting ? 'status' : 'alert'}>
      <div className="agent-conn-card">
        {starting ? (
          <>
            <span className="agent-loading-spinner" />
            <div className="agent-loading-text">{initPhaseLabel(tab?.initPhase ?? null)}</div>
          </>
        ) : (
          <>
            <div className="agent-conn-title">Failed to start agent</div>
            {tab?.initError && <div className="agent-conn-reason">{tab.initError}</div>}
            <button className="conn-btn conn-btn-next agent-conn-btn" onClick={onRetry}>Retry</button>
            {retryDefault}
          </>
        )}
      </div>
    </div>
  );
}
