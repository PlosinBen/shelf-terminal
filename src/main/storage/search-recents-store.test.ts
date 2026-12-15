import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { log } from '@shared/logger';
import { createSearchRecentsStore } from './search-recents-store';

let userData: string;
let file: string;

beforeEach(() => {
  vi.useFakeTimers();
  userData = mkdtempSync(join(tmpdir(), 'shelf-search-recents-'));
  file = join(userData, 'search-recents.json');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(userData, { recursive: true, force: true });
});

it('coalesces writes and flushes the latest project order without persisting tabs', () => {
  const store = createSearchRecentsStore(userData, () => true);
  store.record({ projectId: 'a', tabId: 'tab-a' });
  vi.advanceTimersByTime(200);
  store.record({ projectId: 'b', tabId: 'tab-b' });
  vi.advanceTimersByTime(200);
  expect(existsSync(file)).toBe(false);
  vi.advanceTimersByTime(100);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 1, projectIds: ['b', 'a'] });
  store.record({ projectId: 'b', tabId: 'tab-b2' });
  expect(vi.getTimerCount()).toBe(0);
  store.record({ projectId: 'a', tabId: 'tab-a' });
  expect(store.get()[0]).toEqual({ projectId: 'a', tabId: 'tab-a' });
  store.flush();
  expect(vi.getTimerCount()).toBe(0);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 1, projectIds: ['a', 'b'] });
  expect(createSearchRecentsStore(userData, () => true).get()).toEqual([{ projectId: 'a' }, { projectId: 'b' }]);
});

it('retains the latest 40 projects independently of runtime tab recents', () => {
  const store = createSearchRecentsStore(userData, () => true);
  for (let i = 0; i < 45; i++) store.record({ projectId: String(i), tabId: `tab-${i}` });
  store.flush();
  const ids = Array.from({ length: 40 }, (_, i) => String(44 - i));
  expect(store.get().filter(item => item.tabId).length).toBe(40);
  expect(createSearchRecentsStore(userData, () => true).get()).toEqual(ids.map(projectId => ({ projectId })));
});

it('filters deleted projects at startup and prunes projects and their tabs after removal', () => {
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, projectIds: ['deleted', 'a', 'b', 'a'] }));
  const projects = new Set(['a', 'b']);
  const store = createSearchRecentsStore(userData, id => projects.has(id));
  expect(store.get()).toEqual([{ projectId: 'a' }, { projectId: 'b' }]);
  store.record({ projectId: 'a', tabId: 'tab-a' });
  projects.delete('a');
  store.prune('a');
  store.record({ projectId: 'a', tabId: 'stale-tab' });
  expect(store.get()).toEqual([{ projectId: 'b' }]);
  store.flush();
  expect(createSearchRecentsStore(userData, () => true).get()).toEqual([{ projectId: 'b' }]);
});

it('starts empty with no warning or write for a missing file', () => {
  const warn = vi.spyOn(log, 'warn');
  const store = createSearchRecentsStore(userData, () => true);
  store.flush();
  expect(store.get()).toEqual([]);
  expect(existsSync(file)).toBe(false);
  expect(warn).not.toHaveBeenCalled();
});

it.each(['invalid JSON', '{"schemaVersion":1,"projectIds":[42]}', '{"schemaVersion":2,"projectIds":[]}', 'directory'])
('warns and starts empty for an invalid file (%s)', contents => {
  if (contents === 'directory') mkdirSync(file);
  else writeFileSync(file, contents);
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
  expect(createSearchRecentsStore(userData, () => true).get()).toEqual([]);
  expect(warn).toHaveBeenCalledWith('search-recents', 'Could not read search-recents.json', expect.any(Error));
});
