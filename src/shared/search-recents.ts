export interface Destination {
  projectId: string;
  tabId?: string;
}

export function recordRecent(recents: readonly Destination[], destination: Destination): Destination[] {
  return [destination, ...recents.filter(item =>
    item.projectId !== destination.projectId || item.tabId !== destination.tabId)].slice(0, 40);
}
