import { describe, it, expect, vi } from 'vitest';
import { createDelegationService, delegationRunning, updateQueueActivity, type DelegationDeps } from './delegation';
import { DELEGATION as D, type DelegationView } from '@shared/agent-delegation';

import { createSendQueue } from '../../agent-server/send-queue';

const view = (id: string, worktree = true): DelegationView => ({
  projectId: `project-${id}`, agentViewId: id, tabId: `tab-${id}`, displayName: id,
  projectName: id, cwd: '/test', provider: 'claude', worktree, available: true,
});
function setup(activeParent?: DelegationDeps['activeParent'], consultPending?: DelegationDeps['consultPending']) {
  const main = view('main', false), spike = view('spike'), other = view('other');
  let views = [main, spike, other];
  let seq = 0;
  const deliver = vi.fn<DelegationDeps['deliver']>(async (_target, _input, received, settled) => { received(); settled?.(); return { state: D.DELIVERY.RECEIVED }; });
  const interrupt = vi.fn<NonNullable<DelegationDeps['interrupt']>>().mockResolvedValue({ status: 'interrupt_requested' });
  const service = createDelegationService({ views: () => views, activeParent, consultPending, deliver, interrupt, changed: vi.fn(), mintId: () => `${++seq}` });
  const start = async () => { service.select(main, spike); return (await service.start(main, spike, 'verify A')).delegationId; };
  return { service, main, spike, other, deliver, interrupt, start, setViews: (next: DelegationView[]) => { views = next; } };
}
describe('Shelf delegation', () => {
  it('rechecks a NORMAL reminder that loses admission to a Consult', async () => {
    let pending = false;
    const { main, spike, service, deliver } = setup(undefined, () => pending);
    service.reserve(main, spike, undefined, 'a');
    let finish!: () => void;
    const preparation = new Promise<void>(resolve => { finish = resolve; });
    deliver.mockImplementationOnce(async (_view, _input, _received, _settled, _fold, beforeExecute) => {
      await preparation;
      beforeExecute?.();
      return { state: D.DELIVERY.RECEIVED };
    });
    service.submit(spike, 'a', 'First report');
    expect(deliver).toHaveBeenCalledTimes(1);
    pending = true;
    service.submit(spike, 'a', 'Second report');
    finish();
    await preparation;
    await Promise.resolve();
    service.syncIdle(main);
    expect(deliver).toHaveBeenCalledTimes(1);
    pending = false;
    service.syncIdle(main);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1][4]?.body.content).toContain('Second report');
  });

  it('holds NORMAL reports and starts cooldown only after the last Consult drains', () => {
    vi.useFakeTimers();
    try {
      let pending = true;
      const { main, spike, service, deliver } = setup(undefined, () => pending);
      service.reserve(main, spike, undefined, 'a');
      service.submit(spike, 'a', 'Report');
      expect(deliver).not.toHaveBeenCalled();
      service.pauseReports(main.tabId);
      service.syncIdle(main);
      vi.advanceTimersByTime(20_000);
      expect(service.reportState(main)).toBe('waiting');
      pending = false;
      main.running = true;
      service.syncIdle(main);
      vi.advanceTimersByTime(20_000);
      expect(deliver).not.toHaveBeenCalled();
      main.running = false;
      service.syncIdle(main);
      vi.advanceTimersByTime(9999);
      expect(deliver).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(deliver).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('restarts the idle interval only after a queued, unstarted user message leaves the server queue', () => {
    vi.useFakeTimers();
    try {
      const { main, spike, service, deliver } = setup();
      const activity = { queueBusy: false, activeExecutions: 0, serverExecutions: 0 };
      const handle = vi.fn(async () => {});
      const queue = createSendQueue({
        handle, terminateExecution: vi.fn(), onHandleError: vi.fn(),
        emitSnapshot: items => updateQueueActivity(activity, items, () => {
          main.running = delegationRunning(activity);
          service.syncIdle(main);
        }),
      });
      service.reserve(main, spike, undefined, 'a');
      service.pauseReports(main.tabId);
      service.submit(spike, 'a', 'Ready');
      vi.advanceTimersByTime(9999);
      void queue.runControl(() => new Promise<void>(() => {}), false);
      queue.enqueue({ clientMsgId: 'parent-message' });
      expect(queue.snapshot()).toEqual([{ clientMsgId: 'parent-message', state: 'queued' }]);
      vi.advanceTimersByTime(20_000);
      expect(handle).not.toHaveBeenCalled();
      expect(service.reportState(main)).toBe('waiting');
      expect(service.listReports(main, true).count).toBe(0);
      queue.cancel('parent-message');
      vi.advanceTimersByTime(9999);
      expect(deliver).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(service.reportState(main)).toBe('normal');
    } finally { vi.useRealTimers(); }
  });
  it('requires continuous idle and coalesces waiting reports', () => {
    vi.useFakeTimers();
    try {
      const { main, spike, service, deliver } = setup();
      service.reserve(main, spike, undefined, 'a');
      service.pauseReports(main.tabId);
      service.submit(spike, 'a', 'one');
      service.submit(spike, 'a', 'two');
      vi.advanceTimersByTime(9999);
      main.running = true;
      service.syncIdle(main);
      vi.advanceTimersByTime(10_000);
      main.running = false;
      service.syncIdle(main);
      vi.advanceTimersByTime(9999);
      service.pauseReports(main.tabId);
      vi.advanceTimersByTime(9999);
      expect(service.listReports(main, true).count).toBe(0);
      expect(deliver).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(service.listReports(main, true).count).toBe(2);
    } finally { vi.useRealTimers(); }
  });
  it('keeps manual pause across input and clears waiting timers on close', async () => {
    vi.useFakeTimers();
    try {
      const { main, spike, service, deliver } = setup();
      service.reserve(main, spike, undefined, 'a');
      service.pauseReports(main.tabId);
      service.pauseParentReports(main);
      service.pauseReports(main.tabId);
      vi.advanceTimersByTime(10_000);
      expect(service.reportState(main)).toBe('paused');
      await service.resumeParentReports(main);
      service.pauseReports(main.tabId);
      expect(vi.getTimerCount()).toBe(1);
      service.prepareClose([main.tabId]);
      expect(vi.getTimerCount()).toBe(0);
      expect(service.reportState(main)).toBe('normal');
      expect(deliver).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('sends a follow-up to a restored Antigravity worker', async () => {
    const { service, main, spike, deliver } = setup();
    main.provider = 'antigravity';
    spike.provider = 'antigravity';
    service.restore(main, spike, 'restored');
    expect(service.candidates(main).some(c => c.view.agentViewId === spike.agentViewId)).toBe(true);
    await service.send(main, 'restored', 'Restored follow-up');
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it('keeps delivery under the parent’s control between workers', async () => {
    const { main, spike, other, service, deliver } = setup(v => v.agentViewId === 'main');
    service.reserve(main, spike, undefined, 'a');
    service.stop('a');
    service.pauseReports(main.tabId);
    service.pauseReports(other.tabId);
    expect(service.reportsPaused(main)).toBe(true);
    expect(service.reportsPaused(other)).toBe(false);
    service.reserve(main, other, undefined, 'b');
    service.submit(other, 'b', 'Ready');
    expect(deliver).not.toHaveBeenCalled();
    await service.resumeParentReports(main);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it('marks the child unavailable when its last known session disappears from the live views', () => {
    const { main, spike, service, setViews } = setup();
    service.reserve(main, spike, undefined, 'a');
    setViews([main]);
    expect(service.status(main, 'a')[0]).toMatchObject({ available: false, execution: 'unknown' });
    expect(service.snapshots()[0].spike).toMatchObject({ projectId: spike.projectId, available: false });
  });
  it('requires picker authorization, worktree target and exclusive recipient ownership', async () => {
    const { service, main, spike, other, start } = setup();
    await expect(service.start(main, spike, 'A')).rejects.toThrow('Select');
    expect(() => service.select(spike, main)).toThrow('worktree');
    expect(() => service.select(spike, spike)).toThrow('same View');
    await start();
    expect(() => service.select(other, spike)).toThrow(D.ERROR.OCCUPIED);
  });
  it('keeps disconnected workers selectable while disabling running, assigned and no-Agent targets', () => {
    const { service, main, spike, other, setViews } = setup();
    const empty = { ...other, projectId: 'empty', agentViewId: '' };
    setViews([main, { ...spike, available: false }, { ...other, running: true }, empty]);
    expect(service.candidates(main).map(c => c.unavailableReason)).toEqual([null, 'Agent View is running', 'No saved Agent View']);
    service.reserve(main, spike, undefined, 'assigned');
    expect(service.candidates(main)[0].unavailableReason).toBe(D.ERROR.OCCUPIED);
    expect(() => service.select(main, spike)).toThrow(D.ERROR.OCCUPIED);
    expect(() => service.select(main, other)).toThrow('running');
    expect(() => service.select(main, empty)).toThrow('No saved Agent View');
  });
  it('keeps one result and relation across extraction and subsequent phases; state never leaks result', async () => {
    const { service, main, spike, deliver, start } = setup(); const id = await start();
    service.progress(spike, id, 'progress secret'); service.submit(spike, id, '\n  result secret\n\nFull details');
    expect(() => service.submit(spike, id, 'overwrite')).toThrow(D.ERROR.RESULT_EXISTS);
    expect(JSON.stringify(service.status(main, id))).not.toMatch(/secret/);
    expect(JSON.stringify(service.snapshots())).not.toContain('result secret');
    await service.extract(id);
    expect(deliver.mock.calls[0][4]).toBeUndefined();
    expect(deliver.mock.calls[1][4]).toEqual({
      label: 'Worker (spike)', subtitle: 'result secret', body: { content: '\n  result secret\n\nFull details' },
    });
    expect(service.snapshots()[0].resultState).toBeNull();
    await service.send(main, id, 'verify B');
    service.submit(spike, id, 'B result');
    expect(deliver).toHaveBeenCalledTimes(3);
    expect(service.snapshots()).toHaveLength(1);
  });
  it('rejects main work during intervention without blocking progress or results', async () => {
    const { service, main, spike, start, deliver } = setup(); const id = await start();
    expect(() => service.assertUserInput(spike.tabId)).toThrow('Intervene');
    service.intervene(id, true); service.assertUserInput(spike.tabId);
    await expect(service.send(main, id, 'B')).rejects.toThrow(D.ERROR.INTERVENING);
    service.progress(spike, id, 'debugging'); service.submit(spike, id, 'A');
    service.intervene(id, false); await service.send(main, id, 'B');
    expect(deliver).toHaveBeenCalledTimes(2);
  });
  it('checks participant roles and refuses stale delegation IDs after stop', async () => {
    const { service, main, spike, other, start } = setup(); const id = await start();
    expect(() => service.submit(main, id, 'fake')).toThrow(D.ERROR.FORBIDDEN);
    expect(() => service.status(other, id)).toThrow(D.ERROR.FORBIDDEN);
    await expect(service.send(other, id, 'fake')).rejects.toThrow(D.ERROR.FORBIDDEN);
    service.stop(id); expect(service.snapshots()).toEqual([]);
    await expect(service.start(main, spike, 'again')).rejects.toThrow('Select');
    const next = await start(); expect(next).not.toBe(id);
    expect(() => service.submit(spike, id, 'late')).toThrow(D.ERROR.MISSING);
  });
  it('requires discard confirmation for stop and atomic multi-View closure', async () => {
    const { service, main, spike, start } = setup(); const id = await start(); service.submit(spike, id, 'A');
    expect(() => service.stop(id)).toThrow(D.ERROR.DISCARD);
    expect(service.prepareClose([main.tabId])).toBe(false);
    expect(service.snapshots()).toHaveLength(1);
    expect(service.prepareClose([spike.tabId], true)).toBe(true);
    expect(service.snapshots()).toEqual([]);
  });
  it('retains failed/unknown extractions and reconciles late receipt without automatic resend', async () => {
    const { service, spike, start, deliver } = setup(); const id = await start(); service.submit(spike, id, 'A');
    deliver.mockImplementationOnce(async () => ({ state: D.DELIVERY.FAILED, error: 'offline' }));
    await service.extract(id); expect(service.snapshots()[0].resultState).toBe(D.RESULT.READY);
    let late!: () => void;
    deliver.mockImplementationOnce(async (_target, _input, received) => { late = received; return { state: D.DELIVERY.UNKNOWN }; });
    await service.extract(id); expect(service.snapshots()[0].resultState).toBe(D.RESULT.UNKNOWN);
    await expect(service.extract(id)).rejects.toThrow('No result');
    late(); expect(service.snapshots()[0].resultState).toBeNull();
  });
  it('supports multiple delegates but keeps worker results and authorizations separate', async () => {
    const { service, main, spike, other, start } = setup(); const first = await start();
    service.select(main, other); const second = (await service.start(main, other, 'another experiment')).delegationId;
    expect(service.status(main)).toHaveLength(2);
    expect(service.status(spike)).toHaveLength(1);
    expect(() => service.submit(spike, second, 'wrong target')).toThrow(D.ERROR.FORBIDDEN);
    service.submit(spike, first, 'A'); service.submit(other, second, 'B');
    service.stop(first, true);
    expect(service.status(main).map(entry => entry.delegationId)).toEqual([second]);
  });
  it('does not enter intervention if the recipient View is already missing', async () => {
    const { service, main, start, setViews } = setup(); const id = await start();
    setViews([main]);
    expect(() => service.intervene(id, true)).toThrow('no longer open');
    expect(service.snapshots()[0].intervening).toBe(false);
  });
});

describe('Autopilot worktree handoff', () => {
  it('holds one assignment per worker across admission, uncertain receipt and reports, and cancels only its active work ID', async () => {
    const { service, main, spike, other, deliver, interrupt } = setup();
    service.reserve(main, spike, undefined, 'a');
    service.reserve(main, other, undefined, 'b');
    let finish!: () => void;
    deliver.mockImplementationOnce(async (_view, _input, _received, settled) => {
      finish = settled!;
      return { state: D.DELIVERY.UNKNOWN };
    });
    const first = service.send(main, 'a', 'Check A', { workNote: { id: 'note-a', revision: 1 } });
    expect(service.activeNoteWork('a', 'note-a')).toBeDefined();
    expect(service.activeNoteWork('a', 'unrelated-note')).toBeUndefined();
    await expect(service.send(main, 'a', 'Duplicate A')).rejects.toThrow('busy');
    const { workId } = await first;
    expect(service.status(main, 'a')[0].activeWorkId).toBe(workId);
    await service.send(main, 'b', 'Independent B');
    service.pauseReports(main.tabId);
    service.submit(spike, 'a', 'Question', workId);
    expect(service.activeNoteWork('a', 'note-a')).toBe(workId);
    await expect(service.send(main, 'a', 'Still busy')).rejects.toThrow('busy');
    await expect(service.cancelWork(other, 'a', workId!)).rejects.toThrow(D.ERROR.FORBIDDEN);
    service.intervene('a', true);
    await expect(service.cancelWork(main, 'a', workId!)).rejects.toThrow(D.ERROR.INTERVENING);
    service.intervene('a', false);
    await expect(service.cancelWork(main, 'a', 'unrelated')).rejects.toThrow('Unknown work ID');
    expect(interrupt).not.toHaveBeenCalled();
    await expect(service.cancelWork(main, 'a', workId!)).resolves.toEqual({ status: 'interrupt_requested' });
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(main, spike, 'a', deliver.mock.calls[0][1].msgId);
    finish();
    deliver.mockResolvedValueOnce({ state: D.DELIVERY.RECEIVED });
    const next = await service.send(main, 'a', 'Continue without consuming the report');
    expect(next.workId).not.toBe(workId);
    expect(service.activeNoteWork('a', 'note-a')).toBeUndefined();
    await expect(service.cancelWork(main, 'a', workId!)).resolves.toEqual({ status: 'not_running' });
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls.map(call => call[0])).toEqual([spike, other, spike]);
    service.stop('a');
    await expect(service.cancelWork(main, 'a', next.workId!)).rejects.toThrow('outside active');
  });
  it('claims one retry per pending first assignment and ignores duplicate readiness', async () => {
    const { main, spike, service, deliver } = setup();
    spike.available = false;
    service.reserve(main, spike, 'First assignment');
    expect(service.claimInitializationRetry(spike)).toBe(true);
    expect(service.claimInitializationRetry(spike)).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
    spike.available = true;
    await Promise.all([service.ready(spike), service.ready(spike)]);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0][1].content).toContain('First assignment');
  });

  it('leaves manual, already ready and released workers outside automatic initialization retry', async () => {
    const { main, spike, other, service, deliver, start } = setup();
    await start();
    spike.available = false;
    expect(service.claimInitializationRetry(spike)).toBe(false);
    service.reserve(main, other, 'First assignment', 'other');
    expect(service.claimInitializationRetry(other)).toBe(false);
    other.available = false;
    other.initError = 'Login required';
    expect(service.claimInitializationRetry(other)).toBe(false);
    delete other.initError;
    expect(service.claimInitializationRetry(other)).toBe(true);
    service.stop('other');
    deliver.mockClear();
    expect(service.claimInitializationRetry(other)).toBe(false);
    service.initFailure(other, 'Late error');
    other.available = true;
    await service.ready(other);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('waits for the intended ready View, dispatches once and never repeats an uncertain send', async () => {
    const { main, spike, other, service, deliver } = setup();
    service.reserve(main, spike, 'Read note A');
    await service.ready(other);
    await service.ready({ ...spike, available: false });
    expect(deliver).not.toHaveBeenCalled();
    spike.available = false;
    service.initFailure(spike, 'Sign in first');
    service.initFailure(spike, 'Sign in first');
    expect(service.snapshots()[0].autopilot).toMatchObject({ waiting: true, initError: 'Sign in first' });
    const { reports } = service.listReports(main);
    expect(reports).toHaveLength(1);
    expect(service.getReport(main, reports[0].reportId).content).toContain('Sign in first');
    expect(deliver.mock.calls.map(call => call[0])).toEqual([main]);
    spike.available = true;
    deliver.mockResolvedValueOnce({ state: 'unknown' });
    await Promise.all([service.ready(spike), service.ready(spike)]);
    await service.ready(spike);
    expect(deliver.mock.calls.map(call => call[0])).toEqual([main, spike]);
    expect(deliver.mock.calls[1][1].content).toContain('Read note A');
    expect(service.status(main)[0]).toMatchObject({ delivery: { state: 'unknown' } });
  });

  it('drops the held assignment on recovery without recording a delivery or sending it on readiness', async () => {
    const { main, spike, service, deliver } = setup();
    spike.available = false;
    service.reserve(main, spike, 'Held assignment', 'a');
    service.recover(main, spike, 'a');
    spike.available = true;
    await service.ready(spike);
    expect(service.status(main, 'a')[0].delivery).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
    await service.send(main, 'a', 'Explicit assignment');
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('tracks initialization errors through retries independently of report notification', async () => {
    const { main, spike, service, deliver, setViews } = setup();
    service.reserve(main, spike, undefined, 'a');
    const state = () => service.snapshots()[0].autopilot;
    spike.available = false;
    service.initFailure(spike, 'Sign in first');
    deliver.mockResolvedValueOnce({ state: 'failed', error: 'Parent notification failed' });
    await service.sendReport('a', state()!.reports[0].reportId);
    expect(state()).toMatchObject({ initError: 'Sign in first', noticeError: 'Parent notification failed' });
    setViews([main]);
    expect(state()?.initError).toBe('Sign in first');
    setViews([main, spike]);
    expect(state()?.initError).toBe('Sign in first');
    service.initFailure(spike, 'Retry failed');
    expect(state()?.initError).toBe('Retry failed');
    spike.available = true;
    await service.ready(spike);
    expect(state()?.initError).toBeUndefined();
    expect(state()?.noticeError).toBe('Parent notification failed');
    expect(state()?.reports).toHaveLength(2);
    setViews([main]);
    expect(state()?.initError).toBeUndefined();
    expect(service.snapshots()[0].spike).toMatchObject({ available: false, connectionDead: true });
  });

  it('keeps A and B reports in arrival order across a parent pause, including late reports from ended work', async () => {
    const { main, spike, other, service, deliver } = setup();
    service.reserve(main, spike, 'A');
    await service.ready(spike);
    const a = service.snapshots()[0].id;
    const work = await service.send(main, a, 'Revision A');
    service.pauseReports(main.tabId);
    service.reserve(main, other, 'B');
    await service.ready(other);
    const b = service.snapshots()[1].id;
    deliver.mockClear();
    service.submit(other, b, 'B finished');
    service.submit(spike, a, 'A verified', work.workId);
    expect(deliver).not.toHaveBeenCalled();
    expect(service.listReports(main, true).count).toBe(0);
    const listed = service.listReports(main);
    expect(listed.reports.map(r => r.summary)).toEqual(['B finished', 'A verified']);
    expect(listed.reports.map(r => r.child.agentViewId)).toEqual([other.agentViewId, spike.agentViewId]);
    const reportId = listed.reports[1].reportId;
    expect(() => service.consumeReport(other, reportId)).toThrow('unavailable');
    expect(() => service.submit(other, b, 'wrong assignment', work.workId)).toThrow('Unknown work ID');
    await service.sendReport(a, reportId);
    expect(deliver.mock.calls[0][1].content).toContain(reportId);
    expect(deliver.mock.calls[0][4]).toEqual({
      label: 'Worker (spike)', subtitle: 'A verified', body: { content: 'A verified' },
    });
    expect(service.getReport(main, reportId)).toEqual(service.getReport(main, reportId));
    expect(service.getReport(main, reportId)).toMatchObject({ workId: work.workId, content: 'A verified' });
    expect(service.consumeReport(main, reportId)).toEqual({ remaining: 1 });
    expect(service.isAutopilotWorker(spike)).toBe(true);
    service.stop(a);
    expect(service.isAutopilotWorker(spike)).toBe(false);
    service.submit(spike, a, 'Late report', work.workId);
    expect(deliver).toHaveBeenCalledTimes(1);
    await service.resumeReports(b);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1][4]).toEqual({
      label: 'Autopilot', subtitle: '1 report ready · other', body: { content: '- other — B finished' },
    });
    expect(service.listReports(main, true).reports.map(r => r.summary)).toEqual(['B finished']);
    expect(service.listReports(main).count).toBe(2);
    await expect(service.send(main, a, 'again')).rejects.toThrow('no longer exists');
  });
  it('summarizes all ready reports in arrival order when resuming their delivery', async () => {
    const { main, spike, other, service, deliver } = setup();
    service.reserve(main, spike, undefined, 'a');
    service.reserve(main, other, undefined, 'b');
    service.pauseParentReports(main);
    service.submit(other, 'b', 'B finished');
    service.submit(spike, 'a', 'A verified');
    await service.resumeReports('a');
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0][4]).toEqual({
      label: 'Autopilot', subtitle: '2 reports ready · other, spike',
      body: { content: '- other — B finished\n- spike — A verified' },
    });
  });
});
