import { describe, it, expect, vi } from 'vitest';
import { configureDelegationRuntime, selectDelegationTarget, resolveDelegationTarget, cancelDelegationPickers } from './delegation-runtime';
import { createDelegationService } from './delegation';
import { DELEGATION as D, type DelegationView, type DelegationPicker } from '@shared/agent-delegation';
import type { AutopilotRuntime } from './autopilot';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';

describe('delegation target picker round-trip', () => {
  function setup(show = true) {
    const main: DelegationView = { projectId: 'main', agentViewId: 'view-main', tabId: 'tab-main', displayName: 'main', projectName: 'main', cwd: '/', provider: 'claude', worktree: false, available: true };
    const spike = { ...main, projectId: 'spike', agentViewId: 'view-spike', tabId: 'tab-spike', worktree: true };
    const service = createDelegationService({ views: () => [main, spike], changed: vi.fn(), mintId: () => 'delegation', deliver: async () => ({ state: D.DELIVERY.RECEIVED }) });
    const picker = vi.fn((_request: DelegationPicker | { requestId: string }) => show);
    configureDelegationRuntime({ service, caller: () => main, picker,
      autopilot: { candidates: () => [spike] } as unknown as AutopilotRuntime });
    return { main, spike, service, picker };
  }
  it('waits for explicit selection, then grants only that caller-target pair', async () => {
    const { picker, main, spike, service } = setup();
    const result = selectDelegationTarget({});
    const request = picker.mock.calls[0][0] as DelegationPicker;
    expect(request.candidates.map(c => c.view.agentViewId)).toEqual([spike.agentViewId]);
    await expect(service.start(main, spike, 'premature')).rejects.toThrow('Select');
    resolveDelegationTarget(request.requestId, spike);
    await expect(result).resolves.toMatchObject({ cancelled: false, target: { agentViewId: spike.agentViewId } });
    expect(JSON.stringify(await result)).not.toContain('tabId');
    await expect(service.start(main, spike, 'A')).resolves.toHaveProperty('delegationId');
  });
  it('cancels on caller closure or absent UI; never leaves an authorization', async () => {
    const { picker, main, spike, service } = setup();
    const result = selectDelegationTarget({});
    cancelDelegationPickers([main.tabId]);
    await expect(result).resolves.toEqual({ cancelled: true });
    await expect(service.start(main, spike, 'A')).rejects.toThrow('Select');
    expect(picker).toHaveBeenCalledTimes(2);
    setup(false); await expect(selectDelegationTarget({})).resolves.toEqual({ cancelled: true });
  });
  it('expires pending selection without establishing a grant', async () => {
    vi.useFakeTimers();
    try {
      setup(); const result = selectDelegationTarget({});
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await expect(result).resolves.toEqual({ cancelled: true });
    } finally { vi.useRealTimers(); }
  });
  it('includes an Antigravity parent and worker in the consent picker', async () => {
    const { picker, main, spike, service } = setup();
    main.provider = ANTIGRAVITY_PROVIDER;
    spike.provider = ANTIGRAVITY_PROVIDER;
    const result = selectDelegationTarget({}, spike);
    const request = picker.mock.calls[0][0] as DelegationPicker;
    expect(request.candidates.map(c => c.view.agentViewId)).toEqual([spike.agentViewId]);
    expect(service.consumeSelection(main, spike)).toBe(false);
    resolveDelegationTarget(request.requestId, spike);
    await expect(result).resolves.toMatchObject({ cancelled: false });
    expect(service.consumeSelection(main, spike)).toBe(true);
  });
  it('rejects a forged target outside the displayed parent scope and clears earlier consent on cancellation', async () => {
    const { picker, main, spike, service } = setup();
    service.select(main, spike);
    const cancelled = selectDelegationTarget({});
    resolveDelegationTarget((picker.mock.calls[0][0] as DelegationPicker).requestId, null);
    await expect(cancelled).resolves.toEqual({ cancelled: true });
    expect(service.consumeSelection(main, spike)).toBe(false);
    const forged = selectDelegationTarget({});
    resolveDelegationTarget((picker.mock.calls[2][0] as DelegationPicker).requestId, { ...spike, projectId: 'elsewhere' });
    await expect(forged).resolves.toMatchObject({ cancelled: true, error: expect.stringContaining('outside this selection') });
    expect(service.consumeSelection(main, spike)).toBe(false);
  });
});

it('preflights targeted and untargeted selection before invoking the picker', async () => {
  const main: DelegationView = { projectId: 'main', agentViewId: 'parent', tabId: 'parent-tab', displayName: 'parent',
    projectName: 'main', cwd: '/', provider: 'claude', worktree: false, available: true };
  const worker = { ...main, projectId: 'worker', agentViewId: 'worker', tabId: 'worker-tab', worktree: true, running: true };
  const other = { ...worker, projectId: 'other', agentViewId: 'other', tabId: 'other-tab', running: false };
  let allowed = [worker];
  const service = createDelegationService({ views: () => [main, worker, other], changed: vi.fn(), mintId: () => 'delegation',
    occupied: ref => ref.agentViewId === worker.agentViewId && !worker.running, deliver: async () => ({ state: D.DELIVERY.RECEIVED }) });
  const picker = vi.fn((_request: DelegationPicker | { requestId: string }) => false);
  configureDelegationRuntime({ service, caller: () => main, picker,
    autopilot: { candidates: () => allowed } as unknown as AutopilotRuntime });
  await expect(selectDelegationTarget({}, { ...worker, projectId: 'outside' })).rejects.toThrow('Worker is outside this project');
  await expect(selectDelegationTarget({}, worker)).rejects.toThrow('Agent View is running');
  await expect(selectDelegationTarget({})).rejects.toThrow('Agent View is running');
  worker.running = false;
  await expect(selectDelegationTarget({}, worker)).rejects.toThrow(D.ERROR.OCCUPIED);
  allowed = [];
  await expect(selectDelegationTarget({})).rejects.toThrow('No worktree Agent candidates');
  expect(picker).not.toHaveBeenCalled();
  allowed = [worker, other];
  await expect(selectDelegationTarget({})).resolves.toEqual({ cancelled: true });
  expect(picker.mock.calls[0][0]).toMatchObject({ candidates: [
    { view: worker, unavailableReason: D.ERROR.OCCUPIED },
    { view: other, unavailableReason: null },
  ] });
});
