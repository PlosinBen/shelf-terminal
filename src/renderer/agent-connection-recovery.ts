import { AGENT_STOP_RECOVERY_PHASE } from '@shared/types';
import { peekAgentTab, type AgentTabState } from './agentTabStore';
import { isAgentConnectionDead } from './store-projects';

export function isAgentSendBlockedByConnection(tabId: string): boolean {
  return isAgentConnectionDead(tabId) || !!peekAgentTab(tabId)?.recoveringConnection;
}

export function isAutomaticStopRecovery(tab: AgentTabState | undefined): boolean {
  return tab?.initStatus === 'starting' && tab.initPhase === AGENT_STOP_RECOVERY_PHASE;
}
