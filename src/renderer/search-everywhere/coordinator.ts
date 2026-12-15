import type { SearchEverywhereItem, SearchEverywhereProvider } from './types';

export interface SearchGroup {
  id: string;
  label: string;
  items: readonly SearchEverywhereItem[];
  pending?: boolean;
  failed?: boolean;
}

function sorted(items: readonly SearchEverywhereItem[]) {
  return [...items].sort((first, second) => second.score - first.score);
}

export function createSearchCoordinator() {
  let controller: AbortController | undefined;
  function cancel() {
    controller?.abort();
  }

  function search(providers: readonly SearchEverywhereProvider[], query: string, publish: (groups: SearchGroup[]) => void) {
    cancel();
    const { signal } = controller = new AbortController();
    if (!query) {
      publish([{ id: 'recent', label: 'Recent', items: sorted(providers.flatMap(provider => provider.getRecents?.() ?? [])) }]);
      return;
    }
    const groups = providers.map(({ id, label }): SearchGroup => ({ id, label, items: [] }));
    function settle(index: number, update: Partial<SearchGroup>) {
      if (signal.aborted) return;
      groups[index] = { ...groups[index], ...update, pending: false };
      publish([...groups]);
    }

    providers.forEach((provider, index) => {
      try {
        const result = provider.search(query, { signal });
        if (result instanceof Promise) {
          groups[index].pending = true;
          void result.then(
            items => settle(index, { items: sorted(items) }),
            () => settle(index, { failed: true }),
          );
        } else {
          groups[index].items = sorted(result);
        }
      } catch {
        groups[index].failed = true;
      }
    });
    publish([...groups]);
  }

  return { search, cancel };
}
