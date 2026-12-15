import { describe, expect, it, vi } from 'vitest';
import { recordRecent } from '@shared/search-recents';
import { createDoubleShift } from '@shared/double-shift';
import type { SearchProjectSummary, SearchSnapshot } from '@shared/search-everywhere';
import type { Destination } from '@shared/search-recents';
import { createSearchCoordinator, type SearchGroup } from './coordinator';
import { fuzzy } from './fuzzy';
import { createSearchProviders } from './providers';
import type { SearchEverywhereItem, SearchEverywhereProvider } from './types';

describe('fuzzy matching', () => {
  it('prioritizes contiguous matches, then initials, then a general subsequence', () => {
    const exact = fuzzy('SFTP', 'sf')!;
    const initials = fuzzy('Shelf Files', 'sf')!;
    const sequence = fuzzy('ShelfProfile', 'sf')!;
    expect(exact.score).toBeGreaterThan(initials.score);
    expect(initials.score).toBeGreaterThan(sequence.score);
    expect(initials.indices).toEqual([0, 6]);
    expect(fuzzy('Shelf', 'ls')).toBeUndefined();
    expect(fuzzy('🍵中文', '中')?.indices).toEqual([1]);
  });
});

describe('Double Shift', () => {
  const shift = { key: 'Shift', code: 'ShiftLeft', repeat: false, isComposing: false,
    altKey: false, ctrlKey: false, metaKey: false, keyCode: 16 };

  it('requires two complete taps and can be used again', () => {
    const { input } = createDoubleShift();
    for (const time of [0, 400]) {
      expect(input(shift, true, time)).toBe(false);
      expect(input(shift, false, time + 10)).toBe(false);
      expect(input(shift, true, time + 100)).toBe(false);
      expect(input(shift, false, time + 110)).toBe(true);
    }
  });

  it.each([{ key: 'a' }, { repeat: true }, { isComposing: true }, { ctrlKey: true }, { keyCode: 229 }])(
    'invalidates a sequence when a key event contains %o', pollution => {
      const { input } = createDoubleShift();
      input(shift, true, 0);
      input(shift, false, 10);
      input({ ...shift, ...pollution }, true, 50);
      input(shift, true, 100);
      expect(input(shift, false, 110)).toBe(false);
    },
  );

  it('ignores Shift when a printable key is held before the first tap', () => {
    const { input } = createDoubleShift();
    const key = { ...shift, key: 'a', code: 'KeyA' };
    input(key, true, 0);
    for (const time of [10, 100]) {
      input(shift, true, time);
      expect(input(shift, false, time + 10)).toBe(false);
    }
    input(key, false, 120);
    input(shift, true, 130);
    expect(input(shift, false, 140)).toBe(false);
    input(shift, true, 150);
    expect(input(shift, false, 160)).toBe(true);
  });

  it('rejects long holds and expired tap pairs', () => {
    const { input } = createDoubleShift();
    input(shift, true, 0);
    input(shift, false, 400);
    input(shift, true, 410);
    expect(input(shift, false, 420)).toBe(false);
    input(shift, true, 850);
    expect(input(shift, false, 860)).toBe(false);
  });
});

const item = (title: string): SearchEverywhereItem => ({ id: title, title, icon: null, score: 1, onSelect() {} });

describe('provider coordination', () => {
  it('publishes synchronous results immediately and settles providers independently', async () => {
    const publish = vi.fn();
    const { search } = createSearchCoordinator();
    search([
      { id: 'first', label: 'First', search: () => [item('sync')] },
      { id: 'second', label: 'Second', search: async () => [item('later')] },
      { id: 'third', label: 'Third', search: async () => { throw new Error('unavailable'); } },
    ], 'query', publish);
    expect(publish.mock.lastCall?.[0]).toMatchObject([{ items: [{ title: 'sync' }] }, { pending: true }, { pending: true }]);
    await Promise.resolve();
    expect(publish.mock.lastCall?.[0]).toMatchObject([
      { items: [{ title: 'sync' }] }, { pending: false, items: [{ title: 'later' }] }, { pending: false, failed: true },
    ]);
  });

  it('aborts and ignores a superseded response, and uses recents for an empty query', async () => {
    const publish = vi.fn();
    const { search } = createSearchCoordinator();
    let signal: AbortSignal | undefined;
    let complete!: (items: SearchEverywhereItem[]) => void;
    const provider: SearchEverywhereProvider = {
      id: 'test', label: 'Test',
      search: (_, options) => {
        signal = options.signal;
        return new Promise(resolve => { complete = resolve; });
      },
      getRecents: () => [item('recent')],
    };
    search([provider], 'query', publish);
    search([provider], '', publish);
    expect(signal?.aborted).toBe(true);
    complete([item('stale')]);
    await Promise.resolve();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.lastCall?.[0]).toMatchObject([{ label: 'Recent', items: [{ title: 'recent' }] }]);
  });
});

describe('current search destinations', () => {
  const consoleTab = { id: 'console', title: 'Console', type: 'terminal' } as const;
  const parent: SearchProjectSummary = {
    id: 'parent', title: 'Alpha Workspace', name: 'Alpha Workspace', location: '/alpha',
    connection: 'Local', detached: false, unavailable: false,
    tabs: [consoleTab, { ...consoleTab, id: 'sibling' }],
  };
  const child: SearchProjectSummary = {
    ...parent, id: 'child', title: 'feat/search', name: 'Search worktree',
    parent: parent.title, location: '/search', tabs: [consoleTab],
  };
  const active = { projectId: parent.id, tabId: consoleTab.id };
  const snapshot: SearchSnapshot = {
    projects: [child, parent],
    recents: [active, { projectId: parent.id }, { projectId: parent.id, tabId: 'sibling' }, { projectId: child.id }],
  };

  function runSearch(query: string, active: Destination | undefined, data = snapshot) {
    let groups: SearchGroup[] = [];
    const providers = createSearchProviders(data, active, vi.fn());
    createSearchCoordinator().search(providers, query, results => { groups = results; });
    return groups;
  }

  it('ranks the exact parent name first above a worktree matching by subtitle', () => {
    const [projects] = runSearch(parent.title, active);
    expect(projects.items).toMatchObject([
      { title: parent.title, badges: ['Local', 'Current'] },
      { title: child.title, badges: ['Worktree', 'Local'] },
    ]);
    expect(projects.items[1].subtitleIndices?.map(index => projects.items[1].subtitle?.[index]).join('')).toBe('AlphaWorkspace');
    expect(projects.items.map(item => item.score)).toEqual(runSearch(parent.title, undefined)[0].items.map(item => item.score));
  });

  it('marks only the tab matching both identities among duplicate sibling and project tab names', () => {
    const [, tabs] = runSearch(consoleTab.title, active);
    expect(tabs.items).toMatchObject([
      { id: JSON.stringify([child.id, consoleTab.id]), badges: ['Terminal'] },
      { id: JSON.stringify([parent.id, consoleTab.id]), badges: ['Terminal', 'Current'] },
      { id: JSON.stringify([parent.id, 'sibling']), badges: ['Terminal'] },
    ]);
  });

  it('marks a disconnected active project', () => {
    const [projects, tabs] = runSearch(parent.title, { projectId: parent.id }, {
      ...snapshot, projects: [{ ...parent, tabs: [] }],
    });
    expect(projects.items).toMatchObject([{ badges: ['Local', 'Disconnected', 'Current'] }]);
    expect(tabs.items).toEqual([]);
  });

  it('keeps Window independent of Current in the detached renderer and main placeholder', () => {
    const data = { ...snapshot, projects: [{ ...parent, detached: true }] };
    const [detachedProjects, detachedTabs] = runSearch(parent.title, active, data);
    expect(detachedProjects.items[0].badges).toEqual(['Local', 'Window', 'Current']);
    expect(detachedTabs.items[0].badges).toEqual(['Terminal', 'Window', 'Current']);
    const [mainProjects, mainTabs] = runSearch(parent.title, undefined, data);
    expect(mainProjects.items[0].badges).toEqual(['Local', 'Window']);
    expect(mainTabs.items[0].badges).toEqual(['Terminal', 'Window']);
  });

  it('returns to Recent without the active project or tab after clearing the query', () => {
    const providers = createSearchProviders(snapshot, active, vi.fn());
    const { search } = createSearchCoordinator();
    const publish = vi.fn();
    search(providers, parent.title, publish);
    expect(publish.mock.lastCall?.[0][0].items[0].badges).toContain('Current');
    search(providers, '', publish);
    expect(publish.mock.lastCall?.[0]).toMatchObject([{
      label: 'Recent',
      items: [
        { id: JSON.stringify([parent.id, 'sibling']), badges: ['Terminal'] },
        { title: child.title, badges: ['Worktree', 'Local'] },
      ],
    }]);
  });
});

it('deduplicates visited project and tab identities while keeping the most recent first', () => {
  const project = { projectId: 'p' };
  const tab = { projectId: 'p', tabId: 't' };
  const otherTab = { projectId: 'q', tabId: 't' };
  expect(recordRecent([project, tab, otherTab], tab)).toEqual([tab, project, otherTab]);
});

describe('compound project and tab matching', () => {
  const project: SearchProjectSummary = {
    id: 'shelf', title: '🍵Shelf', name: 'Shelf', location: '/repo', connection: 'Local',
    detached: false, unavailable: false,
    tabs: [{ id: 'review', title: '🍵Review', type: 'agent', provider: 'fake', sessionName: 'Release audit' }],
  };
  const options = { signal: new AbortController().signal };

  function providers(data = project) {
    return createSearchProviders({ projects: [data], recents: [] }, undefined, vi.fn());
  }

  it('requires every token and keeps scores and sorted Unicode marks under reordering', async () => {
    const [projects, tabs] = providers();
    const query = 'Review vie Shelf audit';
    const results = await tabs.search(query, options);
    expect(results).toMatchObject([{
      title: '🍵Review',
      subtitle: '🍵Shelf · Test Agent · Release audit',
      titleIndices: [1, 2, 3, 4, 5, 6],
      subtitleIndices: [1, 2, 3, 4, 5, 30, 31, 32, 33, 34],
    }]);
    const reversed = await tabs.search('  audit\tShelf\n vie  Review ', options);
    expect(reversed).toMatchObject(results.map(({ score, titleIndices, subtitleIndices }) => ({ score, titleIndices, subtitleIndices })));
    expect(await tabs.search(`${query} zzmissing`, options)).toEqual([]);
    expect(await projects.search('repo\tShelf', options)).toMatchObject([{
      titleIndices: [1, 2, 3, 4, 5],
      subtitleIndices: [1, 2, 3, 4],
    }]);
    expect(await projects.search('Shelf zzmissing', options)).toEqual([]);
  });

  it('preserves single-token weighting and gives an alias-only hit no visible marks', async () => {
    const [, tabs] = providers();
    for (const token of ['Review', 'Shelf', 'Test', 'fake']) {
      const title = fuzzy('🍵Review', token);
      const subtitle = fuzzy('🍵Shelf · Test Agent · Release audit', token);
      const bestAlias = Math.max(...['agent', '/repo', 'Shelf', 'fake'].map(alias => fuzzy(alias, token)?.score ?? 0));
      expect(await tabs.search(token, options)).toMatchObject([{
        score: Math.max(title?.score ?? 0, (subtitle?.score ?? 0) * 0.8, bestAlias * 0.7),
        titleIndices: title?.indices,
        subtitleIndices: subtitle?.indices,
      }]);
    }
  });

  it.each([
    ['Codex', ' codex ', '🍵Shelf'],
    ['Codex 2', 'Codex 2', '🍵Shelf'],
    ['Review', 'Codex', '🍵Shelf · Codex'],
    ['Review', 'Release audit', '🍵Shelf · Codex · Release audit'],
    ['Review', 'Codex 10', '🍵Shelf · Codex 10'],
    ['Codex migration', 'Release audit', '🍵Shelf · Codex · Release audit'],
    ['Codex 1', 'Release audit', '🍵Shelf · Codex · Release audit'],
  ])('deduplicates Agent title %s and session %s', async (title, sessionName, subtitle) => {
    const [, tabs] = providers({ ...project, tabs: [{ id: 'agent', title, type: 'agent', provider: 'codex', sessionName }] });
    expect(await tabs.search('Codex', options)).toMatchObject([{ title, subtitle, badges: ['Agent'] }]);
  });
});
