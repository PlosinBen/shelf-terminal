import type { SearchProjectSummary, SearchSnapshot } from '@shared/search-everywhere';
import type { Destination } from '@shared/search-recents';
import { AgentIcon, CodeIcon, FolderIcon, WebIcon } from '../components/icons';
import { fuzzy } from './fuzzy';
import type { SearchEverywhereItem, SearchEverywhereProvider } from './types';

interface Candidate extends SearchEverywhereItem {
  destination: Destination;
  aliases: string[];
}

export function createSearchProviders(
  snapshot: SearchSnapshot,
  active: Destination | undefined,
  jump: (destination: Destination) => Promise<void>,
): SearchEverywhereProvider[] {
  function isCurrentDestination(destination: Destination) {
    return active?.projectId === destination.projectId
      && (!destination.tabId || destination.tabId === active.tabId);
  }

  function provider(id: string, label: string, candidates: Candidate[]): SearchEverywhereProvider {
    return {
      id,
      label,
      search(query) {
        return candidates.flatMap(item => {
          const title = fuzzy(item.title, query);
          const subtitle = item.subtitle && fuzzy(item.subtitle, query);
          const aliases = item.aliases.map(alias => fuzzy(alias, query)?.score ?? 0);
          const score = Math.max(title?.score ?? 0, (subtitle ? subtitle.score : 0) * 0.8, ...aliases.map(value => value * 0.7));
          return score ? [{
            ...item,
            badges: isCurrentDestination(item.destination) ? [...(item.badges ?? []), 'Current'] : item.badges,
            score,
            titleIndices: title?.indices,
            subtitleIndices: subtitle ? subtitle.indices : undefined,
          }] : [];
        });
      },
      getRecents() {
        return snapshot.recents.flatMap((destination, index) => {
          if (isCurrentDestination(destination)) return [];
          const item = candidates.find(candidate => candidate.destination.projectId === destination.projectId
            && candidate.destination.tabId === destination.tabId);
          return item ? [{ ...item, score: snapshot.recents.length - index }] : [];
        }).slice(0, 8);
      },
    };
  }

  function candidate(project: SearchProjectSummary, tabId?: string) {
    const destination = { projectId: project.id, tabId };
    return {
      id: JSON.stringify([project.id, tabId]),
      destination,
      score: 0,
      onSelect: () => jump(destination),
    };
  }

  return [
    provider('projects', 'Projects', snapshot.projects.map(project => ({
      ...candidate(project),
      title: project.title,
      subtitle: [project.parent, project.location].filter(Boolean).join(' · '),
      icon: <FolderIcon size={16} />,
      disabled: project.unavailable,
      status: project.tabs.length ? 'connected' : 'disconnected',
      badges: [
        ...(project.parent ? ['Worktree'] : []),
        project.connection,
        ...(project.detached ? ['Window'] : []),
        ...(project.unavailable ? ['Unavailable'] : !project.tabs.length ? ['Disconnected'] : []),
      ],
      aliases: [project.name, project.connection],
    }))),
    provider('tabs', 'Tabs', snapshot.projects.flatMap(project => project.tabs.map(tab => ({
      ...candidate(project, tab.id),
      title: tab.title,
      subtitle: [project.title, tab.url].filter(Boolean).join(' · '),
      icon: tab.type === 'agent' ? <AgentIcon size={16} /> : tab.type === 'web' ? <WebIcon size={16} /> : <CodeIcon size={16} />,
      badges: [{ agent: 'Agent', terminal: 'Terminal', web: 'Web' }[tab.type], ...(project.detached ? ['Window'] : [])],
      aliases: [tab.type, project.location, project.name],
    })))),
  ];
}
