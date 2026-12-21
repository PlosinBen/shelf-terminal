import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentWakeDiagnostics } from './wake-diagnostics';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';

function setup() {
  const view = {
    tabId: 'tab-fixture-a', sessionId: 'session-fixture-a', provider: 'codex', metrics: { role: 'view' },
    state: 'streaming', queueBusy: false, pendingPermissions: new Map(),
    wakeConnectionHealth: 'healthy',
  } as const;
  const worker = { ...view, tabId: 'tab-fixture-b', sessionId: 'session-fixture-b', provider: 'claude', metrics: { role: 'worker' } } as const;
  const sessions = new Map<string, typeof view | typeof worker>([[view.tabId, view], [worker.tabId, worker]]);
  const write = vi.fn();
  const diagnostic = createAgentWakeDiagnostics(write, id => sessions.get(id));
  const calls = (name: string) => write.mock.calls.filter(([event]) => event === name).map(([, fields]) => fields);
  return { diagnostic, view, worker, sessions, calls, write };
}

describe('Agent wake diagnostics', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('compares the original turns across checkpoints and keeps Stop and the next submission distinct', () => {
    const { diagnostic: d, view, worker, calls, write } = setup();
    const first = d.begin(view);
    first.executionId = 'execution-one';
    d.submitted(first);
    const silent = d.begin(worker, undefined, 'execution-worker');
    d.suspend();
    vi.setSystemTime(Date.now() + 20_000);
    d.resume();
    expect(calls('resume')[0]).toMatchObject({ sleepMs: 20_000, activeCount: 2 });
    d.observe(first, { type: 'status', payload: { runningDetail: 'Retrying request (1/5)' } });
    d.observe(first, { type: 'status', payload: { runningDetail: null } });
    d.observe(first, { type: 'stream', payload: { type: 'text', msgId: 'stream', content: 'sensitive output' } });
    const stop = d.stop(view, true);
    d.end(first, 'aborted');
    d.idle(view);
    stop(true);

    const message = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'sensitive prompt' });
    if (!message.ok) throw new Error(message.error);
    const next = d.begin(view, message.message);
    next.executionId = 'execution-next';
    d.submitted(next);
    vi.advanceTimersByTime(30_000);

    const [checkpoint] = calls('checkpoint');
    expect(checkpoint).toMatchObject({ delayMs: 30_000, original: [
      { turnId: first.turnId, executionId: 'execution-one', phase: 'ended', progressSinceResume: true, retry: 'cleared',
        lastProgress: { kind: 'text-delta' } },
      { turnId: silent.turnId, executionId: 'execution-worker', phase: 'submitted', progressSinceResume: false,
        connectionHealth: 'healthy', role: 'worker', provider: 'claude' },
    ] });
    expect(calls('stop-requested')[0]).toMatchObject({ origin: 'manual-stop', active: [{ turnId: first.turnId }] });
    expect(calls('stop-result')[0]).toMatchObject({ stopId: calls('stop-requested')[0].stopId, confirmed: true });
    expect(calls('submitted')[1]).toMatchObject({ turnId: next.turnId, executionId: 'execution-next', messageId: message.message.msgId });
    expect(calls('provider-retry-reported')).toHaveLength(1);
    expect(calls('provider-retry-indicator-cleared')).toHaveLength(1);
    expect(JSON.stringify(write.mock.calls)).not.toMatch(/sensitive|Retrying request/);
  });

  it('handles missing suspend, replaces stale timers and identifies missing and recreated Views', () => {
    const { diagnostic: d, view, worker, sessions, calls } = setup();
    d.begin(view);
    d.begin(worker);
    d.resume();
    expect(calls('resume')[0].sleepMs).toBeNull();
    vi.advanceTimersByTime(10_000);
    d.suspend();
    d.resume();
    sessions.delete(worker.tabId);
    sessions.set(view.tabId, { ...view });
    vi.advanceTimersByTime(20_000);
    expect(calls('checkpoint')).toHaveLength(0);
    vi.advanceTimersByTime(40_000);
    expect(calls('checkpoint').map(event => event.delayMs)).toEqual([30_000, 60_000]);
    expect(calls('checkpoint')[1].original.map((row: { view: string }) => row.view)).toEqual(['replaced', 'missing']);
    sessions.set(view.tabId, view);
    d.begin(view);
    d.resume();
    expect(vi.getTimerCount()).toBe(2);
    d.dispose();
    d.resume();
    expect(vi.getTimerCount()).toBe(0);
    expect(calls('resume')).toHaveLength(3);
  });

  it('samples tool and permission milestones without logging content or every chunk', () => {
    const { diagnostic: d, view, write, calls } = setup();
    const turn = d.begin(view);
    for (let i = 0; i < 200; i++) {
      d.observe(turn, { type: 'stream', payload: { type: 'text', msgId: 'stream', content: 'secret text' } });
    }
    expect(write).not.toHaveBeenCalled();
    for (const state of ['running', 'succeeded'] as const) {
      d.observe(turn, { type: 'message', payload: {
        type: 'fold_code', msgId: 'tool-card', label: 'secret tool', execution: { state }, body: { content: 'secret result' },
      } });
    }
    d.milestone(turn, 'permission-requested');
    d.milestone(turn, 'permission-requested');
    d.milestone(turn, 'permission-allowed');
    expect(calls('permission-requested')).toHaveLength(1);
    expect(calls('tool-running')).toHaveLength(1);
    expect(calls('tool-succeeded')).toHaveLength(1);
    expect(JSON.stringify(write.mock.calls)).not.toContain('secret');
  });
});
