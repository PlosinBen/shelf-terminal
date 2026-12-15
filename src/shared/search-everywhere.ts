import type { AgentProvider } from './agent-providers';
import type { Destination } from './search-recents';
import type { TabType } from './types';

export const SEARCH_EVERYWHERE_ACTION = 'searchEverywhere';
export const DOUBLE_SHIFT = 'double-shift';

export interface SearchTabSummary {
  id: string;
  title: string;
  type: TabType;
  url?: string;
  provider?: AgentProvider;
  sessionName?: string;
}

export interface SearchProjectSummary {
  id: string;
  title: string;
  name: string;
  parent?: string;
  location: string;
  connection: string;
  detached: boolean;
  unavailable: boolean;
  tabs: readonly SearchTabSummary[];
}

export interface SearchSnapshot {
  projects: readonly SearchProjectSummary[];
  recents: readonly Destination[];
}

export interface SearchRuntimeReport {
  projects: Array<{ id: string; tabs: SearchTabSummary[] }>;
  active?: Destination;
}
