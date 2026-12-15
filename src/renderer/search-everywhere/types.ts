import type { ReactNode } from 'react';

export interface SearchEverywhereItem {
  id: string;
  icon: ReactNode;
  title: string;
  subtitle?: string;
  badges?: readonly string[];
  status?: 'connected' | 'disconnected';
  disabled?: boolean;
  score: number;
  titleIndices?: readonly number[];
  subtitleIndices?: readonly number[];
  onSelect(): void | Promise<void>;
}

export interface SearchEverywhereProvider {
  id: string;
  label: string;
  search(query: string, options: { signal: AbortSignal }): readonly SearchEverywhereItem[] | Promise<readonly SearchEverywhereItem[]>;
  getRecents?(): readonly SearchEverywhereItem[];
}
