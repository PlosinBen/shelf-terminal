import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import type { Project } from '@shared/projects';
import { setSettings } from '../app-state';
import { workerView } from './worker-prefs';

const query = vi.hoisted(() => vi.fn());
vi.mock('./remote', () => ({ createRemoteBackend: () => ({ queryPreferenceOptions: query }) }));
const parent = { id: 'base', cwd: '/repo', connection: { type: 'local' } } as Project;
const source = { model: 'parent-model', effort: 'high', nativeMode: 'ask' };
const available = (...values: string[]) => ({ state: 'available', options: values.map(value => ({ value, displayName: value })) });
beforeEach(() => {
  query.mockReset().mockResolvedValue({ model: available('worker'), effort: available('low') });
  setSettings({ ...DEFAULT_SETTINGS, workerDefaults: { codex: { model: 'worker', effort: 'low' } } });
});

it('copies other settings while isolating worker defaults by provider', async () => {
  expect(await workerView(parent, 'claude', source, {})).toEqual({ provider: 'claude', prefs: { nativeMode: 'ask' } });
  expect(query).not.toHaveBeenCalled();
  expect(await workerView(parent, 'codex', source, {})).toMatchObject({ pendingWorktreePrefs: { model: 'worker', effort: 'low' } });
  expect(source.model).toBe('parent-model');
});

it('preserves explicit choices for initialization and clears dependent effort for a model override', async () => {
  expect((await workerView(parent, 'codex', source, { model: 'custom' })).pendingWorktreePrefs).toEqual({ model: 'custom' });
  expect((await workerView(parent, 'codex', source, { model: null })).pendingWorktreePrefs).toBeUndefined();
  expect(query).not.toHaveBeenCalled();
});

it('clears both preferences for a retired model and only effort for an incompatible effort', async () => {
  query.mockResolvedValueOnce({ model: available('other'), effort: available('low') });
  const retired = await workerView(parent, 'codex', source, {});
  expect(retired.pendingWorktreePrefs).toBeUndefined();
  expect(retired.workerFallback).toContain('model');
  query.mockResolvedValueOnce({ model: available('worker'), effort: available('medium') });
  const incompatible = await workerView(parent, 'codex', source, {});
  expect(incompatible.pendingWorktreePrefs).toEqual({ model: 'worker' });
  expect(incompatible.workerFallback).toContain('effort');
});

it.each(['auth-required', 'unavailable'])('propagates %s lookup failures', async state => {
  query.mockResolvedValueOnce({ model: { state, reason: state } });
  await expect(workerView(parent, 'codex', source, {})).rejects.toThrow(state);
});
