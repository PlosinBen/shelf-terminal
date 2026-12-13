import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AUTHORIZATION_TIMEOUT_MS, type AuthorizationRequest } from '@shared/authorization';
import { createAuthorizationStore, isForegroundAuthorization } from './authorization-store';

const make = (requestId: string): AuthorizationRequest => ({
  kind: 'web-fetch', projectId: 'project', tabId: 'agent', requestId,
  expiresAt: Date.now() + AUTHORIZATION_TIMEOUT_MS,
  meta: { projectId: 'project', origin: 'https://example.test', registrableDomain: null, method: 'GET' },
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('requires the actual focused window and a known visible caller pane', () => {
  const request = make('first');
  const pane = { projectId: 'project', tabIds: ['agent'] };
  expect(isForegroundAuthorization(request, pane, true)).toBe(true);
  expect(isForegroundAuthorization(request, pane, false)).toBe(false);
  expect(isForegroundAuthorization(request, { ...pane, tabIds: ['terminal'] }, true)).toBe(false);
  expect(isForegroundAuthorization({ projectId: 'project' }, pane, true)).toBe(false);
});

it('pulls pending snapshots on reload and lets a foreground request bypass a background request', () => {
  const store = createAuthorizationStore<string>(vi.fn());
  const background = make('background'), foreground = make('foreground');
  const settle = vi.fn();
  store.add(background, undefined, settle, () => true);
  store.add(foreground, 'owner', settle, () => true);
  expect(store.background()).toEqual([background]);
  expect(store.presented('other')).toEqual([]);
  expect(store.presented('owner')).toEqual([foreground]);
  expect(store.presented('owner')).toEqual([foreground]);
  expect(store.decide('foreground', 'other', 'web-fetch', 'always')).toBe(false);
  expect(store.decide('foreground', 'owner', 'web-fetch', 'once')).toBe(true);
  expect(store.reveal('background', 'owner')).toBe(true);
  expect(store.presented('owner')).toEqual([background]);
  expect(store.background()).toEqual([background]);
  expect(settle).toHaveBeenCalledExactlyOnceWith('once');
});

it('settles caller closure and expiry, rejects replaced transport and removes withdrawn requests', () => {
  const store = createAuthorizationStore<string>(vi.fn());
  const closed = vi.fn(), expired = vi.fn(), withdrawn = vi.fn(), stale = vi.fn();
  store.add(make('closed'), undefined, closed, () => true);
  store.cancelTab('agent');
  expect(closed).toHaveBeenCalledExactlyOnceWith(null);
  store.add(make('withdrawn'), undefined, withdrawn, () => true);
  store.withdraw('withdrawn');
  expect(store.request('withdrawn')).toBeUndefined();
  expect(withdrawn).not.toHaveBeenCalled();
  store.add(make('stale'), 'owner', stale, () => false);
  expect(store.decide('stale', 'owner', 'web-fetch', 'always')).toBe(false);
  expect(stale).toHaveBeenCalledExactlyOnceWith(null);
  store.add(make('expires'), undefined, expired, () => true);
  vi.advanceTimersByTime(AUTHORIZATION_TIMEOUT_MS - 1);
  expect(store.background()).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(store.background()).toEqual([]);
  expect(expired).toHaveBeenCalledExactlyOnceWith(null);
});
