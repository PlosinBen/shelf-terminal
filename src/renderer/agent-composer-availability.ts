import { peekAgentTab } from './agentTabStore';
import { getDelegations } from './delegationStore';
import { isAgentConnectionDead } from './store-connection-health';

export function isDelegationLocked(tabId: string, entries: ReturnType<typeof getDelegations>['entries']): boolean {
  const delegation = entries.find(entry => !entry.autopilot?.ended && entry.spike.tabId === tabId);
  return !!delegation && !delegation.intervening;
}

export function canEditAgentDraft(tabId: string): boolean {
  const tab = peekAgentTab(tabId);
  return tab?.initStatus === 'ready' && !tab.authRequired && !tab.recoveringConnection
    && !isAgentConnectionDead(tabId) && !isDelegationLocked(tabId, getDelegations().entries);
}
