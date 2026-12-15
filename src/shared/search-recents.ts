export interface Destination {
  projectId: string;
  tabId?: string;
}

export const SEARCH_RECENTS_LIMIT = 40;

export function recordRecent(recents: readonly Destination[], destination: Destination): Destination[] {
  let sameScopeCount = 1;
  return [destination, ...recents.filter(item =>
    (item.projectId !== destination.projectId || item.tabId !== destination.tabId)
      && ((item.tabId === undefined) !== (destination.tabId === undefined)
        || ++sameScopeCount <= SEARCH_RECENTS_LIMIT))];
}
