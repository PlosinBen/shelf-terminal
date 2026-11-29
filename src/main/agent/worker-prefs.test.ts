import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { resolveChildPreferences, type WorktreePrefOptions } from '@shared/worktree-agent-prefs';
import { setSettings } from '../app-state';
import { workerView } from './worker-prefs';

const query = vi.hoisted(() => vi.fn());
vi.mock('./remote', () => ({ createRemoteBackend: () => ({ queryPreferenceOptions: query }) }));
const source = { model: 'parent-model', effort: 'high', nativeMode: 'ask' };
const available = (...values: string[]): WorktreePrefOptions => ({ state: 'available', options: values.map(value => ({ value, displayName: value })) });
beforeEach(() => {
  query.mockReset().mockResolvedValue({ model: available('worker'), effort: available('low') });
  setSettings({ ...DEFAULT_SETTINGS, workerDefaults: { codex: { model: 'worker', effort: 'low' } } });
});

it('copies other settings while isolating worker defaults by provider', async () => {
  expect(await workerView('claude', source, {})).toEqual({ provider: 'claude', prefs: { nativeMode: 'ask' } });
  expect(query).not.toHaveBeenCalled();
  expect(await workerView('codex', source, {})).toMatchObject({ pendingWorktreePrefs: { model: 'worker', effort: 'low' } });
  expect(source.model).toBe('parent-model');
});

it('preserves explicit choices for initialization and clears dependent effort for a model override', async () => {
  expect((await workerView('codex', source, { model: 'custom' })).pendingWorktreePrefs).toEqual({ model: 'custom' });
  expect((await workerView('codex', source, { model: null })).pendingWorktreePrefs).toBeUndefined();
  expect(query).not.toHaveBeenCalled();
});

it('resolves fallback against child options and retains explicit effort for initialization', () => {
  const prefs = { model: 'worker', effort: 'high' };
  const missing = { model: available('other'), effort: available('low') };
  expect(resolveChildPreferences(prefs, ['model'], missing).applied).toEqual({ effort: 'high' });
  expect(resolveChildPreferences(prefs, ['model', 'effort'], missing).applied).toEqual({});
  expect(resolveChildPreferences(prefs, ['model', 'effort'], { ...missing, model: available('worker') }).applied).toEqual({ model: 'worker' });
});

it('retains pending settings for sign-in and reports lookup failures', () => {
  const prefs = { model: 'worker' };
  expect(resolveChildPreferences(prefs, ['model'], { model: { state: 'auth-required', reason: 'login' }, effort: available() }))
    .toEqual({ applied: prefs, authRequired: true });
  expect(() => resolveChildPreferences(prefs, ['model'], { model: { state: 'unavailable', reason: 'offline' }, effort: available() }))
    .toThrow('offline');
});

it('retains a preferred model and explicit effort even when the parent catalog omits the model', async () => {
  query.mockResolvedValueOnce({ model: available('parent-only'), effort: available('low') });
  expect(await workerView('codex', source, { effort: 'high' })).toMatchObject({
    pendingWorktreePrefs: { model: 'worker', effort: 'high' }, appPreferenceKeys: ['model'],
  });
});
