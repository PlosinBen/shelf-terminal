import { providerLabel } from '@shared/agent-providers';
import type { SearchProjectSummary, SearchSnapshot, SearchTabSummary } from '@shared/search-everywhere';
import type { Destination } from '@shared/search-recents';
import { AgentIcon, CodeIcon, FolderIcon, WebIcon } from '../components/icons';
import { fuzzy } from './fuzzy';
import type { SearchEverywhereItem, SearchEverywhereProvider } from './types';

interface Candidate extends SearchEverywhereItem {
  destination: Destination;
  aliases: string[];
}

function matchTokens(item: Candidate, tokens: string[]) {
  const titleHits = new Set<number>();
  const subtitleHits = new Set<number>();
  let score = 0;
  for (const token of tokens) {
    const title = fuzzy(item.title, token);
    const subtitle = item.subtitle ? fuzzy(item.subtitle, token) : undefined;
    const bestAliasScore = Math.max(0, ...item.aliases.map(alias => fuzzy(alias, token)?.score ?? 0));
    const tokenScore = Math.max(title?.score ?? 0, (subtitle?.score ?? 0) * 0.8, bestAliasScore * 0.7);
    if (!tokenScore) return;
    score += tokenScore;
    title?.indices.forEach(index => titleHits.add(index));
    subtitle?.indices.forEach(index => subtitleHits.add(index));
  }
  if (!score) return;
  return {
    score,
    titleIndices: titleHits.size ? [...titleHits].sort((a, b) => a - b) : undefined,
    subtitleIndices: subtitleHits.size ? [...subtitleHits].sort((a, b) => a - b) : undefined,
  };
}

function tabSearchFields(project: SearchProjectSummary, tab: SearchTabSummary) {
  const aliases: string[] = [tab.type, project.location, project.name];
  if (tab.type !== 'agent') return { subtitle: [project.title, tab.url].filter(Boolean).join(' · '), aliases };

  const normalize = (value: string) => value.trim().toLowerCase();
  const label = tab.provider ? providerLabel(tab.provider) : undefined;
  const sessionName = tab.sessionName?.trim();
  const parts = [project.title];
  const subtitleValues = new Set([normalize(tab.title), normalize(project.title)]);
  const providerPrefix = `${normalize(label ?? '')} `;
  const numbered = (name: string) => {
    const normalized = normalize(name);
    return normalized.startsWith(providerPrefix) && /^(?:[2-9]|[1-9]\d+)$/u.test(normalized.slice(providerPrefix.length));
  };
  const addPart = (part: string) => {
    const normalized = normalize(part);
    if (subtitleValues.has(normalized)) return;
    parts.push(part);
    subtitleValues.add(normalized);
  };
  if (label && !numbered(tab.title) && !numbered(sessionName ?? '')) addPart(label);
  if (sessionName) addPart(sessionName);

  const subtitle = parts.filter(Boolean).join(' · ');
  const visibleFields = new Set([normalize(tab.title), normalize(subtitle)]);
  const seenAliases = new Set(aliases.map(normalize));
  for (const alias of [tab.provider, label, sessionName]) {
    if (!alias) continue;
    const normalized = normalize(alias);
    if (visibleFields.has(normalized) || seenAliases.has(normalized)) continue;
    aliases.push(alias);
    seenAliases.add(normalized);
  }
  return { subtitle, aliases };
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
        // Accumulate in a stable order so floating-point scores are identical for token permutations.
        const tokens = query.trim().split(/\s+/u).filter(Boolean).sort();
        return candidates.flatMap(item => {
          const match = matchTokens(item, tokens);
          return match ? [{
            ...item,
            ...match,
            badges: isCurrentDestination(item.destination) ? [...(item.badges ?? []), 'Current'] : item.badges,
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
      ...tabSearchFields(project, tab),
      icon: tab.type === 'agent' ? <AgentIcon size={16} /> : tab.type === 'web' ? <WebIcon size={16} /> : <CodeIcon size={16} />,
      badges: [{ agent: 'Agent', terminal: 'Terminal', web: 'Web' }[tab.type], ...(project.detached ? ['Window'] : [])],
    })))),
  ];
}
