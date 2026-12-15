import { peekAgentTab, type AgentTabState } from './agentTabStore';
import { isAgentConnectionDead } from './store-projects';

export function isAgentSendBlockedByConnection(tabId: string): boolean {
  return isAgentConnectionDead(tabId) || !!peekAgentTab(tabId)?.recoveringConnection;
}

type AgentConnectionState = Pick<AgentTabState, 'initStatus' | 'recoveringConnection'>;

export function agentReconnectPresentation(tab: AgentConnectionState | undefined, dead: boolean) {
  if (tab?.recoveringConnection && tab.initStatus === 'starting') {
    return 'reconnecting';
  }
  if (tab?.recoveringConnection || (tab?.initStatus === 'ready' && dead)) return 'manual';
  return 'initialization';
}
