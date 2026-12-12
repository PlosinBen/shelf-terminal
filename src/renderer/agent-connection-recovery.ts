import { AGENT_STOP_RECOVERY_PHASE } from '@shared/types';
import { peekAgentTab, type AgentTabState } from './agentTabStore';
import { isAgentConnectionDead } from './store-projects';

export function isAgentSendBlockedByConnection(tabId: string): boolean {
  return isAgentConnectionDead(tabId) || !!peekAgentTab(tabId)?.recoveringConnection;
}

type AgentConnectionState = Pick<AgentTabState, 'initStatus' | 'initPhase' | 'recoveringConnection'>;

export function isAutomaticStopRecovery(tab: AgentConnectionState | undefined): boolean {
  return tab?.initStatus === 'starting' && tab.initPhase === AGENT_STOP_RECOVERY_PHASE;
}

export function agentReconnectPresentation(tab: AgentConnectionState | undefined, dead: boolean) {
  if (isAutomaticStopRecovery(tab) && !dead) return 'hidden';
  if (tab?.recoveringConnection && tab.initStatus === 'starting' && !isAutomaticStopRecovery(tab)) {
    return 'reconnecting';
  }
  if (tab?.recoveringConnection || (tab?.initStatus === 'ready' && dead)) return 'manual';
  return 'initialization';
}
