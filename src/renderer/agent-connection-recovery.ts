import { peekAgentTab } from './agentTabStore';
import { isAgentConnectionDead } from './store-projects';

export function isAgentSendBlockedByConnection(tabId: string): boolean {
  return isAgentConnectionDead(tabId) || !!peekAgentTab(tabId)?.recoveringConnection;
}
