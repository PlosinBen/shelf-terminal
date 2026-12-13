import { expect, it } from 'vitest';
import type { AttentionBlocker } from '@shared/attention';
import { createAttentionRegistry } from './attention-registry';

const permission: AttentionBlocker = {
  key: 'permission', kind: 'permission', projectId: 'work', destination: { tabId: 'agent' },
  title: 'Work / Claude', detail: 'Allow Write?',
};
const worker: AttentionBlocker = {
  key: 'worker', kind: 'worker', projectId: 'home',
  title: 'Worker', detail: 'Offline',
  destination: { parent: { projectId: 'home', agentViewId: 'parent' }, delegationId: 'worker' },
};

it('deduplicates a worker across windows and prefers its open tab over the parent row', () => {
  const registry = createAttentionRegistry<string>();
  registry.report('main', [worker]);
  const occurrence = registry.items()[0].occurrence;
  registry.report('detached', [{ ...worker, projectId: 'work', destination: { tabId: 'worker-tab' } }]);
  expect(registry.items()).toMatchObject([{ occurrence, projectId: 'work', destination: { tabId: 'worker-tab' } }]);
  registry.remove('detached');
  expect(registry.items()).toMatchObject([{ occurrence, projectId: 'home', destination: worker.destination }]);
});

it('freezes a transfer and replaces the old snapshot with the new owner and the same occurrence', () => {
  const registry = createAttentionRegistry<string>();
  registry.report('main', [permission, worker]);
  const occurrence = registry.items()[0].occurrence;
  registry.begin('work');
  registry.report('main', [worker]);
  registry.report('detached', []);
  expect(registry.items()).toMatchObject([{ occurrence }, { kind: 'worker' }]);
  expect(registry.destination(occurrence, () => true)).toBeUndefined();

  const handoff = registry.finish('work', 'detached')!;
  expect(registry.report('main', [permission], handoff)).toBe(false);
  registry.report('detached', [permission], handoff);
  expect(registry.destination(occurrence, () => true)).toMatchObject({ owner: 'detached', item: { occurrence } });
  registry.remove('main');
  expect(registry.items()).toMatchObject([{ occurrence }]);
});

it('uses an empty READY snapshot as a removal and rejects stale occurrences after a same-ID recurrence', () => {
  const registry = createAttentionRegistry<string>();
  registry.report('main', [permission]);
  const original = registry.items()[0].occurrence;
  registry.begin('work');
  registry.report('detached', [], registry.finish('work', 'detached'));
  expect(registry.items()).toEqual([]);
  registry.report('detached', [permission]);
  const current = registry.items()[0].occurrence;
  expect(current).not.toBe(original);
  expect(registry.destination(original, () => true)).toBeUndefined();
  expect(registry.destination(current, () => false)).toBeUndefined();
  registry.remove('detached');
  expect(registry.destination(current, () => true)).toBeUndefined();
  expect(registry.items()).toEqual([]);
});

it('drops a stale transfer on timeout without affecting unrelated projects', () => {
  const registry = createAttentionRegistry<string>();
  registry.report('main', [permission, worker]);
  registry.begin('work');
  const handoff = registry.finish('work', 'detached')!;
  registry.expire(handoff);
  expect(registry.report('detached', [permission], handoff)).toBe(false);
  expect(registry.items().map(item => item.key)).toEqual(['worker']);
});
